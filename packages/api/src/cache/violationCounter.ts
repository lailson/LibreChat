import { logger } from '@librechat/data-schemas';
import { ViolationTypes } from 'librechat-data-provider';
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
 * one round-trip — the same bytes `Keyv#set` writes, so readers that inspect
 * the raw key (the fleet's unban runbook validates exactly this envelope shape)
 * keep working. Without Redis, increments for the same key are serialized on an
 * in-process promise chain, which is the best a single-process store can offer.
 */

const VIOLATION_INCREMENT_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
local prev = 0
if raw then
  local ok, decoded = pcall(cjson.decode, raw)
  if not ok or type(decoded) ~= 'table' or tonumber(decoded['value']) == nil then
    return redis.error_reply('violation counter value is not a keyv envelope with a numeric count')
  end
  prev = tonumber(decoded['value'])
end
local count = prev + tonumber(ARGV[1])
local countStr = count == math.floor(count) and string.format('%.0f', count) or tostring(count)
local payload = '{"value":' .. countStr .. '}'
if ARGV[3] ~= '' then
  payload = '{"value":' .. countStr .. ',"expires":' .. ARGV[3] .. '}'
end
if ARGV[2] ~= '' then
  redis.call('SET', KEYS[1], payload, 'PX', ARGV[2])
else
  redis.call('SET', KEYS[1], payload)
end
return countStr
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

/** The raw Redis key a Keyv store for `namespace` addresses `key` as (global prefix included). */
function rawRedisKey(namespace: string, key: string): string {
  const prefix = cacheConfig.REDIS_KEY_PREFIX
    ? `${cacheConfig.REDIS_KEY_PREFIX}${cacheConfig.GLOBAL_PREFIX_SEPARATOR}`
    : '';
  return `${prefix}${namespace}:${key}`;
}

async function incrementInRedis(
  namespace: string,
  key: string,
  score: number,
): Promise<ViolationIncrement> {
  const ttl = cacheConfig.VIOLATION_SCORE_TTL;
  const arguments_ = [
    String(score),
    typeof ttl === 'number' ? String(ttl) : '',
    /** `expires` is exactly what Keyv writes: the app clock plus the TTL, when one is set. */
    typeof ttl === 'number' ? String(Date.now() + ttl) : '',
  ];
  const raw = await observeRedisOperation('keyv', namespace, 'eval', () =>
    evalKeyvRedisScript(VIOLATION_INCREMENT_SCRIPT, {
      keys: [rawRedisKey(namespace, key)],
      arguments: arguments_,
    }),
  );
  const count = Number(raw);
  return { prev: count - score, count };
}

/**
 * Atomically adds `score` to the `violations:<type>` counter stored under `key`
 * and returns the counter before and after the increment.
 *
 * @param type - Violation type; must be a known `ViolationTypes` value.
 * @param key - The store key `logViolation` computes (`<type>:<userId>` with Redis, `userId` without).
 * @param score - Severity to add to the counter.
 * @returns `{ prev, count }` — the counter before and after this increment.
 * @throws When `type` is not a known violation type, or when the stored value is
 * corrupt (the same deserialize error a Keyv `get` would raise today).
 */
export async function incrementViolationCount(
  type: string,
  key: string,
  score: number,
): Promise<ViolationIncrement> {
  if (!Object.values(ViolationTypes).includes(type as ViolationTypes)) {
    throw new Error(`Invalid violation type: ${type}`);
  }
  const namespace = `violations:${type}`;
  if (keyvRedisClient) {
    try {
      return await incrementInRedis(namespace, key, score);
    } catch (error) {
      // Fall through to the Keyv read-modify-write below: on the same failing
      // client, KeyvRedis swallows connection errors exactly as it always has
      // (a dropped increment, not a thrown one), so a Redis outage cannot turn
      // a violation log into a 500. A corrupt value still throws — from the
      // Keyv get below, like today.
      logger.error('[violations] atomic Redis increment failed, falling back to Keyv:', error);
    }
  }
  const cache = violationCache(type);
  return withKeyQueue(`${namespace}:${key}`, async () => {
    const prev = +((await cache.get(key)) ?? 0);
    const count = prev + score;
    await cache.set(key, count);
    return { prev, count };
  });
}
