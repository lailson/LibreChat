/**
 * Concurrency and failure contracts for the violation counter.
 *
 * The Keyv path (no Redis client) must serialize increments per key: N
 * concurrent calls with score S leave the counter at exactly N*S. The Redis
 * path is mocked at the script boundary so each failure class is provable:
 * any transport failure — pre-execution or ambiguous — drops the increment
 * with a NON-MUTATING snapshot read (a Keyv `get` deletes expired entries and
 * could delete a fresh concurrent write through its stale-snapshot cleanup),
 * and a corrupt-counter/overflow reply propagates like the old Keyv
 * deserialize error did.
 */

import { Keyv } from 'keyv';
import { logger } from '@librechat/data-schemas';

/** In-memory stand-in for the violation stores, one per namespace, like the module's memo. */
const mockStores = new Map<string, Keyv>();

/** Raw read/write on the mocked stores' internal Map — bypasses Keyv entirely. */
const storeMap = (namespace: string): Map<string, string> | undefined => {
  const store = mockStores.get(namespace);
  return store
    ? ((store.opts as unknown as { store?: Map<string, string> }).store ?? undefined)
    : undefined;
};

/** Stands in for the node-redis client: a raw GET that never mutates anything. */
type MockRedisClient = { get: (rawKey: string) => Promise<string | null> };

const redisClientMock = (): MockRedisClient => ({
  get: async (rawKey) => {
    for (const store of mockStores.values()) {
      if (store.namespace && rawKey.startsWith(`${store.namespace}:`)) {
        return storeMap(store.namespace.slice('violations:'.length))?.get(rawKey) ?? null;
      }
    }
    return null;
  },
});

/** Controls the module's Redis branch without touching process env. */
let mockKeyvRedisClient: MockRedisClient | null = null;
const mockEvalScript = jest.fn();

jest.mock('~/cache/redisClients', () => ({
  ...jest.requireActual('~/cache/redisClients'),
  get keyvRedisClient() {
    return mockKeyvRedisClient;
  },
  evalKeyvRedisScript: (...args: unknown[]) => mockEvalScript(...args),
}));

jest.mock('~/cache/cacheFactory', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Keyv } = require('keyv') as typeof import('keyv');
  return {
    violationCache: (namespace: string): Keyv => {
      let store = mockStores.get(namespace);
      if (!store) {
        store = new Keyv({ namespace: `violations:${namespace}` });
        mockStores.set(namespace, store);
      }
      return store;
    },
  };
});

// The mocked redisClients spreads the real module; keep it from ever building clients.
process.env.USE_REDIS = 'false';

const CORRUPT_COUNTER_REPLY = 'violation counter value is not a numeric keyv envelope or number';

describe('incrementViolationCount', () => {
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    mockKeyvRedisClient = null;
    mockEvalScript.mockReset();
    errorSpy = jest.spyOn(logger, 'error');
  });

  describe('in-process store (no Redis client)', () => {
    test('N concurrent increments with score S add exactly N*S to the counter', async () => {
      const { incrementViolationCount } = await import('~/cache/violationCounter');
      const { violationCache } = await import('~/cache/cacheFactory');
      const key = `user-concurrent-${Date.now()}`;
      const score = 3;
      const bursts = 16;

      const results = await Promise.all(
        Array.from({ length: bursts }, () => incrementViolationCount('message_limit', key, score)),
      );

      expect(results.map((result) => result.count).sort((a, b) => a - b)).toEqual(
        Array.from({ length: bursts }, (_, i) => (i + 1) * score),
      );
      expect(results.map((result) => result.prev).sort((a, b) => a - b)).toEqual(
        Array.from({ length: bursts }, (_, i) => i * score),
      );
      expect(await violationCache('message_limit').get(key)).toBe(bursts * score);
      await violationCache('message_limit').delete(key);
    });

    test('counters for different keys do not lose increments', async () => {
      const { incrementViolationCount } = await import('~/cache/violationCounter');
      const { violationCache } = await import('~/cache/cacheFactory');
      const cache = violationCache('token_balance');
      const base = Date.now();
      const keyA = `user-a-${base}`;
      const keyB = `user-b-${base}`;

      const results = await Promise.all([
        incrementViolationCount('token_balance', keyA, 2),
        incrementViolationCount('token_balance', keyB, 5),
        incrementViolationCount('token_balance', keyA, 2),
        incrementViolationCount('token_balance', keyB, 5),
      ]);

      expect(results.map((result) => result.count).sort((a, b) => a - b)).toEqual([2, 4, 5, 10]);
      expect(await cache.get(keyA)).toBe(4);
      expect(await cache.get(keyB)).toBe(10);
      await cache.delete(keyA);
      await cache.delete(keyB);
    });

    test('resumes from a counter value written by the previous Keyv set path', async () => {
      const { incrementViolationCount } = await import('~/cache/violationCounter');
      const { violationCache } = await import('~/cache/cacheFactory');
      const cache = violationCache('tts_limit');
      const key = `user-resume-${Date.now()}`;
      await cache.set(key, 15);

      const result = await incrementViolationCount('tts_limit', key, 5);

      expect(result).toEqual({ prev: 15, count: 20 });
      expect(await cache.get(key)).toBe(20);
      await cache.delete(key);
    });
  });

  describe('Redis script path (mocked boundary)', () => {
    test('returns the prev/count pair the script replies with', async () => {
      mockKeyvRedisClient = redisClientMock();
      mockEvalScript.mockResolvedValue(['15', '20']);
      const { incrementViolationCount } = await import('~/cache/violationCounter');

      await expect(incrementViolationCount('logins', 'logins:user-x', 5)).resolves.toEqual({
        prev: 15,
        count: 20,
      });
      expect(mockEvalScript).toHaveBeenCalledTimes(1);
      const [, options] = mockEvalScript.mock.calls[0] as unknown as [
        string,
        { keys: string[]; arguments: string[] },
      ];
      expect(options.keys[0]).toContain('violations:logins:logins:user-x');
      expect(options.arguments[0]).toBe('5');
      // score, ttl, expires, now — the app clock the expiry check compares against.
      expect(options.arguments).toHaveLength(4);
    });

    test('a pre-execution rejection drops the increment without writing', async () => {
      mockKeyvRedisClient = redisClientMock();
      mockEvalScript.mockRejectedValue(new Error('The client is closed'));
      const { incrementViolationCount } = await import('~/cache/violationCounter');
      const { violationCache } = await import('~/cache/cacheFactory');
      const cache = violationCache('stt_limit');
      const key = `user-drop-${Date.now()}`;
      await cache.set(key, 15);

      const result = await incrementViolationCount('stt_limit', key, 5);

      // Read-only recovery: honest prev for the log/ban check, no Keyv write
      // that could race an atomic replica over the same Redis.
      expect(result).toEqual({ prev: 15, count: 15 });
      expect(await cache.get(key)).toBe(15);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('failed before execution — dropping this increment'),
        expect.any(Error),
      );
      await cache.delete(key);
    });

    test('an ambiguous rejection reports the counter unchanged instead of double counting', async () => {
      mockKeyvRedisClient = redisClientMock();
      // The command was queued before the socket died: the script may have run.
      mockEvalScript.mockRejectedValue(new Error('Socket closed unexpectedly'));
      const { incrementViolationCount } = await import('~/cache/violationCounter');
      const { violationCache } = await import('~/cache/cacheFactory');
      const cache = violationCache('tool_call_limit');
      const key = `user-ambiguous-${Date.now()}`;
      await cache.set(key, 15);

      const result = await incrementViolationCount('tool_call_limit', key, 5);

      // prev === count: the ban check in banViolation sees no threshold
      // crossing — whether the script applied the 5 or not, this call's
      // crossing is lost and the next multiple carries it.
      expect(result).toEqual({ prev: 15, count: 15 });
      expect(await cache.get(key)).toBe(15);
      expect(mockEvalScript).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('after an ambiguous outcome — dropping this increment'),
        expect.any(Error),
      );
      await cache.delete(key);
    });

    test('a failed call racing an atomic call never overwrites its write (Astra repro)', async () => {
      mockKeyvRedisClient = redisClientMock();
      const { incrementViolationCount } = await import('~/cache/violationCounter');
      const { violationCache } = await import('~/cache/cacheFactory');
      const cache = violationCache('concurrent');
      const key = `user-race-${Date.now()}`;
      await cache.set(key, 15);

      // Replica A: pre-execution failure, drops into the read-only path.
      mockEvalScript.mockImplementationOnce(() =>
        Promise.reject(new Error('The client is closed')),
      );
      // Replica B: the atomic script runs 15 -> 20 and its write is what lands
      // in the shared store (the mock performs it, as the Lua would).
      mockEvalScript.mockImplementationOnce(async () => {
        await cache.set(key, 20);
        return ['15', '20'];
      });

      const [fromFailed, fromAtomic] = await Promise.all([
        incrementViolationCount('concurrent', key, 5),
        incrementViolationCount('concurrent', key, 5),
      ]);

      // Only the atomic replica wrote: the counter keeps its 20 (not the 20
      // the old get→set fallback would have stamped over it), and exactly one
      // call reports a threshold crossing — the duplicate ban is gone.
      expect(await cache.get(key)).toBe(20);
      expect(fromAtomic).toEqual({ prev: 15, count: 20 });
      expect(fromFailed.prev).toBe(fromFailed.count);
      expect(fromFailed.count).toBeGreaterThanOrEqual(15);
      await cache.delete(key);
    });

    test('a corrupt-counter reply propagates like the old Keyv deserialize error', async () => {
      mockKeyvRedisClient = redisClientMock();
      mockEvalScript.mockRejectedValue(new Error(`ERR ${CORRUPT_COUNTER_REPLY}`));
      const { incrementViolationCount } = await import('~/cache/violationCounter');
      const { violationCache } = await import('~/cache/cacheFactory');

      await expect(incrementViolationCount('logins', 'logins:user-x', 5)).rejects.toThrow(
        CORRUPT_COUNTER_REPLY,
      );
      // No Keyv fallback write: the counter is left exactly as it was.
      expect(await violationCache('logins').get('logins:user-x')).toBeUndefined();
    });

    test('the recovery read never deletes: an expired snapshot reports 0 and leaves the key alone', async () => {
      mockKeyvRedisClient = redisClientMock();
      mockEvalScript.mockRejectedValue(new Error('The client is closed'));
      const { incrementViolationCount } = await import('~/cache/violationCounter');
      const { violationCache } = await import('~/cache/cacheFactory');
      const type = 'logins';
      const key = `logins:user-expired-${Date.now()}`;
      const expired = JSON.stringify({ value: 15, expires: Date.now() - 1000 });
      violationCache(type);
      const map = storeMap(type)!;
      map.set(`violations:${type}:${key}`, expired);

      const result = await incrementViolationCount(type, key, 5);

      // Expired snapshot reads as zero — and unlike a Keyv get (which deletes
      // the entry its stale deserialized copy says is expired), the raw
      // envelope is still there, untouched.
      expect(result).toEqual({ prev: 0, count: 0 });
      expect(map.get(`violations:${type}:${key}`)).toBe(expired);
      map.delete(`violations:${type}:${key}`);
    });

    test('a delayed recovery read after a concurrent atomic write keeps the fresh value', async () => {
      mockKeyvRedisClient = redisClientMock();
      const { incrementViolationCount } = await import('~/cache/violationCounter');
      const { violationCache } = await import('~/cache/cacheFactory');
      const type = 'non_browser';
      const key = `non_browser:user-stale-${Date.now()}`;
      const fresh = JSON.stringify({ value: 20, expires: Date.now() + 60000 });
      violationCache(type);
      const map = storeMap(type)!;

      // Replica A fails pre-execution and lands in the snapshot read; replica
      // B is the atomic script, whose write (fresh 20) is what the Lua lands.
      mockEvalScript
        .mockImplementationOnce(() => Promise.reject(new Error('The client is closed')))
        .mockImplementationOnce(async () => {
          map.set(`violations:${type}:${key}`, fresh);
          return ['15', '20'];
        });

      const [fromFailed, fromAtomic] = await Promise.all([
        incrementViolationCount(type, key, 5),
        incrementViolationCount(type, key, 5),
      ]);

      // The recovery read sees the FRESH value (honest prev, no crossing) and
      // nothing is deleted: the key keeps the atomic write even though an
      // expired snapshot passed through the same code path's decode.
      expect(fromAtomic).toEqual({ prev: 15, count: 20 });
      expect(fromFailed).toEqual({ prev: 20, count: 20 });
      expect(map.get(`violations:${type}:${key}`)).toBe(fresh);
      map.delete(`violations:${type}:${key}`);
    });
  });

  test('throws for a type that is not a known violation type', async () => {
    const { incrementViolationCount } = await import('~/cache/violationCounter');
    await expect(incrementViolationCount('not_a_type', 'user', 1)).rejects.toThrow(
      'Invalid violation type: not_a_type',
    );
  });

  test('a non-finite score is logged, never reaches the counter, and reports it unchanged', async () => {
    mockKeyvRedisClient = redisClientMock();
    const { incrementViolationCount } = await import('~/cache/violationCounter');
    const { violationCache } = await import('~/cache/cacheFactory');
    const cache = violationCache('share_limit');
    await cache.set('user', 7);

    for (const score of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      // prev === count === the real counter: no ban, no misleading zero in the log.
      await expect(incrementViolationCount('share_limit', 'user', score)).resolves.toEqual({
        prev: 7,
        count: 7,
      });
    }

    expect(mockEvalScript).not.toHaveBeenCalled();
    expect(await cache.get('user')).toBe(7);
    expect(errorSpy).toHaveBeenCalledTimes(3);
    await cache.delete('user');
  });
});
