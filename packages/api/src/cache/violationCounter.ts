import { logger } from '@librechat/data-schemas';
import { ViolationTypes } from 'librechat-data-provider';
import type { Keyv } from 'keyv';
import { evalKeyvRedisScript, keyvRedisClient } from './redisClients';
import { observeRedisOperation } from './redisTelemetry';
import { violationCache } from './cacheFactory';
import { cacheConfig } from './cacheConfig';

/**
 * Atomic read-modify-write for a violation counter.
 *
 * The counter key is the one `logViolation` has always used: the Keyv store for
 * `violations:<type>`, addressed with the caller's key (`<type>:<userId>` under
 * Redis). Redis mode runs a Lua script that increments the Keyv envelope
 * (`{"value":N,"expires":T}`) and renews the key TTL (`VIOLATION_SCORE_TTL`) in
 * one round-trip — the same bytes `Keyv#set` writes for the non-negative
 * integers these counters hold, so readers that inspect the raw key (the
 * fleet's unban runbook validates exactly this envelope shape) keep working.
 * Without Redis, increments for the same key are serialized on an in-process
 * promise chain, which is the best a single-process store can offer.
 */

/**
 * The script's failure replies; both mean "the script refused to write, the
 * counter is unchanged" and are matched to classify the error as data-level.
 */
const CORRUPT_COUNTER_REPLY = 'violation counter value is not a numeric keyv envelope or number';
const OVERFLOW_COUNTER_REPLY = 'violation counter increment is not a writable number';

/**
 * node-redis rejects these locally, before the command is queued, so nothing
 * could have executed. Every script failure now drops the increment either
 * way; this classification only sharpens the log message ("before execution"
 * versus "ambiguous outcome").
 */
const NOT_EXECUTED_MESSAGES = new Set(['The client is closed', 'The client is offline']);

const VIOLATION_INCREMENT_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
local prev = 0
if raw and raw ~= 'null' then
  local ok, decoded = pcall(cjson.decode, raw)
  if not ok then
    return redis.error_reply('${CORRUPT_COUNTER_REPLY}')
  end
  if type(decoded) == 'table' then
    local value = decoded['value']
    -- Keyv honors a numeric expires on read (expired reads delete the entry and
    -- return undefined, so the counter restarts at zero); replicate that here,
    -- atomically, for the window where the envelope clock has passed but the
    -- Redis key TTL has not. ARGV[4] is the app clock, the one Keyv compares
    -- against. expires null (or non-numeric) keeps the value, like Keyv.
    local expires = decoded['expires']
    local expired = type(expires) == 'number' and expires < tonumber(ARGV[4])
    if value == nil or value == cjson.null or expired then
      prev = 0
    else
      local numeric = tonumber(value)
      if numeric == nil then
        return redis.error_reply('${CORRUPT_COUNTER_REPLY}')
      end
      prev = numeric
    end
  elseif type(decoded) == 'number' then
    prev = decoded
  else
    return redis.error_reply('${CORRUPT_COUNTER_REPLY}')
  end
end
local function numstr(n)
  return n == math.floor(n) and string.format('%.0f', n) or tostring(n)
end
local count = prev + tonumber(ARGV[1])
local countStr = numstr(count)
-- Refuse to write anything that is not a plain JSON number (nan, inf, or
-- scientific notation from huge non-integers): it would poison the envelope
-- for every later violation, and the unban runbook's value check rejects it.
if not countStr:match('^%-?%d+%.?%d*$') then
  return redis.error_reply('${OVERFLOW_COUNTER_REPLY}')
end
local payload = '{"value":' .. countStr .. '}'
if ARGV[3] ~= '' then
  payload = '{"value":' .. countStr .. ',"expires":' .. ARGV[3] .. '}'
end
if ARGV[2] ~= '' then
  redis.call('SET', KEYS[1], payload, 'PX', ARGV[2])
else
  redis.call('SET', KEYS[1], payload)
end
return {numstr(prev), countStr}
`;

export interface ViolationIncrement {
  /** Counter value before this increment; `banViolation` compares it against the new count. */
  prev: number;
  /** Counter value after this increment. */
  count: number;
}

/** Per-key promise chains for the non-Redis path: increments on the same key never interleave. */
const keyQueues = new Map<string, Promise<void>>();

function withKeyQueue<T>(queueKey: string, operation: () => Promise<T>): Promise<T> {
  const previous = keyQueues.get(queueKey) ?? Promise.resolve();
  const result = previous.then(operation, operation);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  keyQueues.set(queueKey, tail);
  void tail.then(() => keyQueues.get(queueKey) === tail && keyQueues.delete(queueKey));
  return result;
}

/**
 * One Keyv per violation type per process. `violationCache` without Redis
 * builds a fresh Keyv around the shared file store on every call, and each
 * Keyv registers listeners on that store — per-violation instances leak
 * listeners exactly when the fallback is hottest (see the MaxListenersExceeded
 * warnings a per-call cache produced). Redis mode is already memoized inside
 * `standardCache`; this covers the rest.
 */
const violationStores = new Map<string, Keyv>();

function counterStore(type: string): Keyv {
  let store = violationStores.get(type);
  if (!store) {
    store = violationCache(type);
    violationStores.set(type, store);
  }
  return store;
}

/** The raw Redis key a Keyv store for `namespace` addresses `key` as (global prefix included). */
function rawRedisKey(namespace: string, key: string): string {
  const prefix = cacheConfig.REDIS_KEY_PREFIX
    ? `${cacheConfig.REDIS_KEY_PREFIX}${cacheConfig.GLOBAL_PREFIX_SEPARATOR}`
    : '';
  return `${prefix}${namespace}:${key}`;
}

/** True when the script itself refused to write, leaving the counter unchanged. */
function isScriptRefusal(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return (
    error.message.includes(CORRUPT_COUNTER_REPLY) || error.message.includes(OVERFLOW_COUNTER_REPLY)
  );
}

/** True only when the error proves the script never reached the server. */
function isDefinitelyNotExecuted(error: unknown): boolean {
  return (
    error instanceof Error &&
    (NOT_EXECUTED_MESSAGES.has(error.message) || error.message.startsWith('NOSCRIPT '))
  );
}

/**
 * Decodes a raw counter envelope for a best-effort snapshot read. Mirrors the
 * script's read semantics — envelope with numeric `value` (null/absent → 0),
 * bare number, JSON `null`, and a numeric `expires` in the past → 0 — but never
 * mutates anything. A Keyv `get` cannot be used for this: it deletes the key
 * when the DESERIALIZED entry is expired, and the raw read, the expiry check
 * and the delete are separate steps — a fresh concurrent write landing between
 * them gets deleted by a stale snapshot. Unparseable input reads as 0; the
 * corrupt case is reported through the script path, not this one.
 */
function decodeCounterSnapshot(raw: string | null | undefined, now: number = Date.now()): number {
  if (raw == null || raw === 'null') {
    return 0;
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return 0;
  }
  if (typeof data === 'number') {
    return Number.isFinite(data) ? data : 0;
  }
  if (typeof data !== 'object' || data === null) {
    return 0;
  }
  const entry = data as { value?: unknown; expires?: unknown };
  if (typeof entry.expires === 'number' && entry.expires < now) {
    return 0;
  }
  if (entry.value == null) {
    return 0;
  }
  const numeric = typeof entry.value === 'number' ? entry.value : Number(entry.value);
  return Number.isFinite(numeric) ? numeric : 0;
}

/**
 * Non-mutating best-effort read of the current counter. Under Redis it is a
 * raw `GET` on the same key the script addresses (never a Keyv `get`, which
 * deletes expired entries — see `decodeCounterSnapshot`). Without Redis the
 * Keyv read is safe: the only writer is the serialized per-key queue in this
 * process, whose get→set unit always rewrites after its own read.
 */
async function readCurrentCounter(type: string, namespace: string, key: string): Promise<number> {
  if (keyvRedisClient) {
    try {
      return decodeCounterSnapshot(await keyvRedisClient.get(rawRedisKey(namespace, key)));
    } catch {
      return 0;
    }
  }
  return +(
    (await counterStore(type)
      .get(key)
      .catch(() => undefined)) ?? 0
  );
}

async function incrementInRedis(
  namespace: string,
  key: string,
  score: number,
): Promise<ViolationIncrement> {
  const ttl = cacheConfig.VIOLATION_SCORE_TTL;
  const ttlMs = typeof ttl === 'number' && ttl > 0 ? ttl : undefined;
  const arguments_ = [
    String(score),
    ttlMs != null ? String(ttlMs) : '',
    /** `expires` is what Keyv writes: the app clock plus the TTL, when one is set. */
    ttlMs != null ? String(Date.now() + ttlMs) : '',
    /** The app clock, the one Keyv compares a numeric `expires` against on read. */
    String(Date.now()),
  ];
  const reply = await observeRedisOperation('keyv', namespace, 'eval', () =>
    evalKeyvRedisScript(VIOLATION_INCREMENT_SCRIPT, {
      keys: [rawRedisKey(namespace, key)],
      arguments: arguments_,
    }),
  );
  const pair = Array.isArray(reply) ? reply : [undefined, reply];
  const prev = Number(pair[0]);
  const count = Number(pair[1]);
  if (!Number.isFinite(prev) || !Number.isFinite(count)) {
    throw new Error(`Unexpected violation counter script reply: ${JSON.stringify(reply)}`);
  }
  return { prev, count };
}

/**
 * Atomically adds `score` to the `violations:<type>` counter stored under `key`
 * and returns the counter before and after the increment.
 *
 * @param type - Violation type; must be a known `ViolationTypes` value.
 * @param key - The store key `logViolation` computes (`<type>:<userId>` with Redis, `userId` without).
 * @param score - Severity to add to the counter. A non-finite score (reachable
 * through `math()` on an env like `0/0`) is logged and not counted — writing it
 * would poison the counter envelope for every later violation; the counter is
 * returned unchanged.
 * @returns `{ prev, count }` — the counter before and after this increment.
 * @throws When `type` is not a known violation type, when the stored value is
 * corrupt (the same deserialize error a Keyv `get` raises), when the
 * accumulated count cannot be written as a plain JSON number (overflow — the
 * key is left untouched), or when the Redis reply is malformed.
 */
export async function incrementViolationCount(
  type: string,
  key: string,
  score: number,
): Promise<ViolationIncrement> {
  if (!Object.values(ViolationTypes).includes(type as ViolationTypes)) {
    throw new Error(`Invalid violation type: ${type}`);
  }
  if (!Number.isFinite(score)) {
    logger.error(`[violations] non-finite score for ${type} (${score}) — not counting it`);
    // Report the counter unchanged: no ban can cross, and the general log
    // records the real previous count instead of a misleading zero.
    const current = await readCurrentCounter(type, `violations:${type}`, key);
    return { prev: current, count: current };
  }
  const namespace = `violations:${type}`;
  if (keyvRedisClient) {
    try {
      return await incrementInRedis(namespace, key, score);
    } catch (error) {
      if (isScriptRefusal(error)) {
        // The script refused to write — corrupt stored value, or an accumulated
        // count that cannot be serialized as a plain number — so the counter is
        // unchanged. Surface it the way the old path did: a Keyv get's
        // JSON.parse threw on the same garbage.
        throw error;
      }
      // Pre-execution or ambiguous, the score is dropped either way. A Keyv
      // get→set "recovery" here would race the atomic path wherever both run
      // against the same Redis — a rolling deploy (old and new replicas) or a
      // degraded fleet (one process with a closed client, another healthy):
      // the fallback reads 15, the atomic replica writes 20, the fallback
      // writes 20 back — an increment lost and a threshold crossing reported
      // twice. Reading without writing reports an honest counter for the
      // general log and the ban check; losing a score is what an outage has
      // always cost here. The read itself is the non-mutating snapshot — a
      // Keyv `get` here could delete a fresh concurrent write through its
      // expired-snapshot cleanup.
      const outcome = isDefinitelyNotExecuted(error)
        ? 'before execution'
        : 'after an ambiguous outcome';
      logger.error(
        `[violations] atomic Redis increment failed ${outcome} — dropping this increment:`,
        error,
      );
      const current = await readCurrentCounter(type, namespace, key);
      return { prev: current, count: current };
    }
  }
  const cache = counterStore(type);
  return withKeyQueue(`${namespace}:${key}`, async () => {
    const prev = +((await cache.get(key)) ?? 0);
    const count = prev + score;
    await cache.set(key, count);
    return { prev, count };
  });
}
