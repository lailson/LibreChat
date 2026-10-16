import { closeRedisClients } from '../redisClients.helper';

/**
 * Redis contract for the violation counter's atomic increment:
 * - N concurrent increments of score S land exactly N*S (no lost updates);
 * - the raw key keeps the exact shape every reader has today — namespace
 *   `violations:<type>`, Keyv key `<type>:<userId>`, global `prefix::` — and the
 *   value stays the Keyv envelope `{"value":N,"expires":T}` the unban runbook
 *   validates (`^{"value":[0-9]+(,"expires":([0-9]+|null))?}$`);
 * - the TTL is renewed on every write (VIOLATION_SCORE_TTL);
 * - a counter last written by the old Keyv get/set path is read back intact
 *   (rolling deploy: old and new code share the same keys).
 */

const REDIS_KEY_PREFIX = 'Cache-Integration-Test';
const TYPE = 'message_limit';

/** The cluster type declares a wider sendCommand; the raw args form is all this spec needs. */
type RawCommandClient = { sendCommand(args: ReadonlyArray<string>): Promise<unknown> };

const rawCommand = async (
  client: NonNullable<typeof import('../../redisClients').keyvRedisClient>,
  args: ReadonlyArray<string>,
): Promise<unknown> => (client as unknown as RawCommandClient).sendCommand([...args]);

describe('incrementViolationCount (Redis)', () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
    process.env.REDIS_PING_INTERVAL = '0';
    process.env.REDIS_KEY_PREFIX = REDIS_KEY_PREFIX;
    process.env.REDIS_RETRY_MAX_ATTEMPTS = '5';
    process.env.USE_REDIS = process.env.USE_REDIS || 'true';
    process.env.USE_REDIS_CLUSTER = process.env.USE_REDIS_CLUSTER || 'false';
    process.env.REDIS_URI = process.env.REDIS_URI || 'redis://127.0.0.1:6379';
    process.env.VIOLATION_SCORE_TTL = '1000 * 60'; // 60s, renewed on every write
    jest.resetModules();
  });

  afterEach(async () => {
    await closeRedisClients();
    process.env = originalEnv;
    jest.resetModules();
  });

  const uniqueKey = (): string =>
    `${TYPE}:user-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  it('N concurrent increments with score S land exactly N*S', async () => {
    const { incrementViolationCount } = await import('~/cache/violationCounter');
    const { violationCache } = await import('~/cache/cacheFactory');
    const { keyvRedisClient, keyvRedisClientReady } = await import('~/cache/redisClients');
    await keyvRedisClientReady;
    const key = uniqueKey();
    const rawKey = `${REDIS_KEY_PREFIX}::violations:${TYPE}:${key}`;
    const bursts = 8;
    const score = 5;

    const results = await Promise.all(
      Array.from({ length: bursts }, () => incrementViolationCount(TYPE, key, score)),
    );

    expect(results.map((result) => result.count).sort((a, b) => a - b)).toEqual(
      Array.from({ length: bursts }, (_, i) => (i + 1) * score),
    );
    expect(results.map((result) => result.prev).sort((a, b) => a - b)).toEqual(
      Array.from({ length: bursts }, (_, i) => i * score),
    );

    // Readable through Keyv exactly as every in-app reader does today.
    expect(await violationCache(TYPE).get(key)).toBe(bursts * score);

    // Raw key shape and Keyv envelope — the contract the unban runbook scans.
    const raw = await keyvRedisClient!.get(rawKey);
    expect(raw).toMatch(/^\{"value":40,"expires":\d+\}$/);

    // TTL renewed by the write (`pttl` is not on the keyv client's command
    // surface; sendCommand reaches it).
    const pttl = Number(await rawCommand(keyvRedisClient!, ['PTTL', rawKey]));
    expect(pttl).toBeGreaterThan(0);
    expect(pttl).toBeLessThanOrEqual(60000);

    await keyvRedisClient!.del(rawKey);
  });

  it('increments a counter last written by the old Keyv get/set path', async () => {
    const { incrementViolationCount } = await import('~/cache/violationCounter');
    const { violationCache } = await import('~/cache/cacheFactory');
    const { keyvRedisClient, keyvRedisClientReady } = await import('~/cache/redisClients');
    await keyvRedisClientReady;
    const key = uniqueKey();
    const rawKey = `${REDIS_KEY_PREFIX}::violations:${TYPE}:${key}`;

    // What a running 0.7.x replica leaves behind: Keyv set of a plain number.
    await violationCache(TYPE).set(key, 15);

    const result = await incrementViolationCount(TYPE, key, 5);

    expect(result).toEqual({ prev: 15, count: 20 });
    expect(await keyvRedisClient!.get(rawKey)).toMatch(/^\{"value":20,"expires":\d+\}$/);
    await keyvRedisClient!.del(rawKey);
  });

  it('writes the bare envelope with no TTL when VIOLATION_SCORE_TTL is disabled', async () => {
    process.env.VIOLATION_SCORE_TTL = '0';
    const { incrementViolationCount } = await import('~/cache/violationCounter');
    const { keyvRedisClient, keyvRedisClientReady } = await import('~/cache/redisClients');
    await keyvRedisClientReady;
    const key = uniqueKey();
    const rawKey = `${REDIS_KEY_PREFIX}::violations:${TYPE}:${key}`;

    await incrementViolationCount(TYPE, key, 6);

    expect(await keyvRedisClient!.get(rawKey)).toBe('{"value":6}');
    expect(await rawCommand(keyvRedisClient!, ['PTTL', rawKey])).toBe(-1);
    await keyvRedisClient!.del(rawKey);
  });

  it('treats a JSON null counter as zero, like the old ?? 0', async () => {
    const { incrementViolationCount } = await import('~/cache/violationCounter');
    const { keyvRedisClient, keyvRedisClientReady } = await import('~/cache/redisClients');
    await keyvRedisClientReady;
    const key = uniqueKey();
    const rawKey = `${REDIS_KEY_PREFIX}::violations:${TYPE}:${key}`;
    await keyvRedisClient!.set(rawKey, 'null');

    const result = await incrementViolationCount(TYPE, key, 5);

    expect(result).toEqual({ prev: 0, count: 5 });
    expect(await keyvRedisClient!.get(rawKey)).toMatch(/^\{"value":5,"expires":\d+\}$/);
    await keyvRedisClient!.del(rawKey);
  });

  it('treats an envelope whose value is null as zero (cjson.null), like the old ?? 0', async () => {
    const { incrementViolationCount } = await import('~/cache/violationCounter');
    const { keyvRedisClient, keyvRedisClientReady } = await import('~/cache/redisClients');
    await keyvRedisClientReady;
    const key = uniqueKey();
    const rawKey = `${REDIS_KEY_PREFIX}::violations:${TYPE}:${key}`;
    // What the old code left behind whenever it serialized a NaN score.
    await keyvRedisClient!.set(rawKey, '{"value":null}');

    const result = await incrementViolationCount(TYPE, key, 5);

    expect(result).toEqual({ prev: 0, count: 5 });
    expect(await keyvRedisClient!.get(rawKey)).toMatch(/^\{"value":5,"expires":\d+\}$/);
    await keyvRedisClient!.del(rawKey);
  });

  it('reads prev from an envelope whose expires is null, and returns prev from the script', async () => {
    const { incrementViolationCount } = await import('~/cache/violationCounter');
    const { keyvRedisClient, keyvRedisClientReady } = await import('~/cache/redisClients');
    await keyvRedisClientReady;
    const key = uniqueKey();
    const rawKey = `${REDIS_KEY_PREFIX}::violations:${TYPE}:${key}`;
    // The shape the unban runbook tolerates and 0.6.x could leave behind.
    await keyvRedisClient!.set(rawKey, '{"value":7,"expires":null}');

    const result = await incrementViolationCount(TYPE, key, 5);

    expect(result).toEqual({ prev: 7, count: 12 });
    expect(await keyvRedisClient!.get(rawKey)).toMatch(/^\{"value":12,"expires":\d+\}$/);
    await keyvRedisClient!.del(rawKey);
  });

  it('rejects a corrupt counter without touching it, like the old Keyv parse error', async () => {
    const { incrementViolationCount } = await import('~/cache/violationCounter');
    const { keyvRedisClient, keyvRedisClientReady } = await import('~/cache/redisClients');
    await keyvRedisClientReady;
    const key = uniqueKey();
    const rawKey = `${REDIS_KEY_PREFIX}::violations:${TYPE}:${key}`;
    await keyvRedisClient!.set(rawKey, 'not-json');

    await expect(incrementViolationCount(TYPE, key, 5)).rejects.toThrow(
      'violation counter value is not a numeric keyv envelope or number',
    );
    // The script wrote nothing: the key keeps its original (corrupt) value.
    expect(await keyvRedisClient!.get(rawKey)).toBe('not-json');
    await keyvRedisClient!.del(rawKey);
  });

  it('keeps exact prev/count for binary-exact fractional scores', async () => {
    const { incrementViolationCount } = await import('~/cache/violationCounter');
    const { violationCache } = await import('~/cache/cacheFactory');
    const { keyvRedisClient, keyvRedisClientReady } = await import('~/cache/redisClients');
    await keyvRedisClientReady;
    const key = uniqueKey();

    const first = await incrementViolationCount(TYPE, key, 0.25);
    const second = await incrementViolationCount(TYPE, key, 0.25);

    expect(first).toEqual({ prev: 0, count: 0.25 });
    // prev comes from the script's own serialization, so it matches count exactly.
    expect(second.prev).toBe(first.count);
    expect(second.count).toBe(0.5);
    expect(await violationCache(TYPE).get(key)).toBe(0.5);
    await keyvRedisClient!.del(`${REDIS_KEY_PREFIX}::violations:${TYPE}:${key}`);
  });
});
