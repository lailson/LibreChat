let mockKeys;
let mockMatchPattern;
let mockMatchPrefix;
let mockScanCalls;
let mockPages;
const mockConstruct = jest.fn();
const mockFlushDb = jest.fn(async () => {
  mockKeys.clear();
});
jest.mock('ioredis', () => {
  class FakeRedis extends require('events').EventEmitter {
    constructor() {
      super();
      mockConstruct();
      process.nextTick(() => this.emit('ready'));
    }
    async keys() {
      return [...mockKeys];
    }
    async scan(cursor, match, pattern, count, size) {
      mockScanCalls.push([cursor, match, pattern, count, size]);
      if (mockPages) {
        return mockPages[cursor];
      }
      return ['0', [...mockKeys].filter((key) => key.startsWith(`${mockMatchPrefix}::`))];
    }
    async del(...keys) {
      for (const key of keys) mockKeys.delete(key);
    }
    async flushdb() {
      return mockFlushDb();
    }
    async disconnect() {}
  }
  FakeRedis.Cluster = class extends FakeRedis {
    nodes() {
      return [this];
    }
  };
  return FakeRedis;
});

describe('cache flush prefix isolation', () => {
  const originalEnv = process.env;
  beforeEach(() => {
    jest.resetModules();
    process.env = {
      ...originalEnv,
      REDIS_URI: 'redis://127.0.0.1:6379',
      REDIS_KEY_PREFIX: 'tenant-a',
    };
    delete process.env.REDIS_KEY_PREFIX_VAR;
    delete process.env.USE_REDIS_CLUSTER;
    mockKeys = new Set(['tenant-a::auth:user', 'tenant-b::auth:user']);
    mockScanCalls = [];
    mockPages = null;
    mockMatchPattern = 'tenant-a::*';
    mockMatchPrefix = 'tenant-a';
    mockConstruct.mockClear();
    mockFlushDb.mockClear();
  });
  afterAll(() => {
    process.env = originalEnv;
  });
  it('deletes only the selected deployment prefix', async () => {
    const { flushRedisCache } = require('../flush-cache');
    expect(await flushRedisCache(false)).toBe(true);
    expect([...mockKeys]).toEqual(['tenant-b::auth:user']);
    expect(mockScanCalls).toEqual([['0', 'MATCH', mockMatchPattern, 'COUNT', 500]]);
    expect(mockFlushDb).not.toHaveBeenCalled();
  });
  it('fails before connecting without a prefix', async () => {
    delete process.env.REDIS_KEY_PREFIX;
    const { flushRedisCache } = require('../flush-cache');
    expect(await flushRedisCache(false)).toBe(false);
    expect(mockConstruct).not.toHaveBeenCalled();
    expect([...mockKeys]).toHaveLength(2);
  });
  it('continues through every scan page', async () => {
    mockKeys = new Set(['tenant-a::one', 'tenant-a::two', 'tenant-b::one']);
    mockPages = { 0: ['7', ['tenant-a::one']], 7: ['0', ['tenant-a::two']] };
    const { flushRedisCache } = require('../flush-cache');
    expect(await flushRedisCache(false)).toBe(true);
    expect([...mockKeys]).toEqual(['tenant-b::one']);
    expect(mockScanCalls.map((call) => call[0])).toEqual(['0', '7']);
  });
  it('scans cluster masters without flushing the database', async () => {
    process.env.USE_REDIS_CLUSTER = 'true';
    const { flushRedisCache } = require('../flush-cache');
    expect(await flushRedisCache(false)).toBe(true);
    expect([...mockKeys]).toEqual(['tenant-b::auth:user']);
    expect(mockScanCalls).toEqual([['0', 'MATCH', mockMatchPattern, 'COUNT', 500]]);
    expect(mockFlushDb).not.toHaveBeenCalled();
  });
  it('escapes wildcard characters in the configured prefix', async () => {
    process.env.REDIS_KEY_PREFIX = 'team*';
    mockMatchPattern = 'team\\*::*';
    mockMatchPrefix = 'team*';
    mockKeys = new Set(['team*::auth:user', 'team-other::auth:user']);
    const { flushRedisCache } = require('../flush-cache');
    expect(await flushRedisCache(false)).toBe(true);
    expect([...mockKeys]).toEqual(['team-other::auth:user']);
    expect(mockScanCalls).toEqual([['0', 'MATCH', mockMatchPattern, 'COUNT', 500]]);
  });
  it('keeps both prefixes on dry run', async () => {
    const { flushRedisCache } = require('../flush-cache');
    expect(await flushRedisCache(true)).toBe(true);
    expect([...mockKeys]).toHaveLength(2);
  });
});
