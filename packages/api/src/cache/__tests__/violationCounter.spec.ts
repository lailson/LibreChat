/**
 * Concurrency contract for the non-Redis violation counter: every increment on
 * the same key is serialized on an in-process promise chain, so a burst of N
 * concurrent calls with score S leaves the counter at exactly N*S and each call
 * observes a distinct prev → count transition. With the store Keyv uses for
 * violations when Redis is off (shared file store), the unserialized
 * get → +score → set that preceded this module lost increments instead.
 */

describe('incrementViolationCount (in-process store)', () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeAll(() => {
    originalEnv = { ...process.env };
    process.env.USE_REDIS = 'false';
    jest.resetModules();
  });

  afterAll(() => {
    process.env = originalEnv;
    jest.resetModules();
  });

  test('N concurrent increments with score S add exactly N*S to the counter', async () => {
    const { incrementViolationCount } = await import('~/cache/violationCounter');
    const { violationCache } = await import('~/cache/cacheFactory');
    const cache = violationCache('message_limit');
    const key = `user-concurrent-${Date.now()}`;
    const score = 3;
    const bursts = 16;

    const results = await Promise.all(
      Array.from({ length: bursts }, () => incrementViolationCount('message_limit', key, score)),
    );

    const counts = results.map((result) => result.count).sort((a, b) => a - b);
    expect(counts).toEqual(Array.from({ length: bursts }, (_, i) => (i + 1) * score));
    expect(results.map((result) => result.prev).sort((a, b) => a - b)).toEqual(
      Array.from({ length: bursts }, (_, i) => i * score),
    );
    expect(await cache.get(key)).toBe(bursts * score);
    await cache.delete(key);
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
    // A pre-existing counter exactly as the old code left it: a Keyv set of a number.
    await cache.set(key, 15);

    const result = await incrementViolationCount('tts_limit', key, 5);

    expect(result).toEqual({ prev: 15, count: 20 });
    expect(await cache.get(key)).toBe(20);
    await cache.delete(key);
  });

  test('throws for a type that is not a known violation type', async () => {
    const { incrementViolationCount } = await import('~/cache/violationCounter');
    await expect(incrementViolationCount('not_a_type', 'user', 1)).rejects.toThrow(
      'Invalid violation type: not_a_type',
    );
  });
});
