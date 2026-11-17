const fs = require('fs');
const path = require('path');
const { MongoMemoryServer } = require('mongodb-memory-server');
const {
  withTestDefaults,
  TEST_ENGINE_CONFIG,
  TEST_CACHE_SIZE_GB,
  TEST_LAUNCH_TIMEOUT_MS,
} = require('../jest.setup.mongo.cjs');

/** Bytes under a directory, following no links. */
function sizeOf(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).reduce((total, entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return total + sizeOf(full);
    }
    return entry.isFile() ? total + fs.statSync(full).size : total;
  }, 0);
}

describe('jest.setup.mongo defaults', () => {
  it('fills in the light WiredTiger flags and a longer launch timeout', () => {
    expect(withTestDefaults({})).toEqual({
      args: [
        `--wiredTigerEngineConfigString=${TEST_ENGINE_CONFIG}`,
        `--wiredTigerCacheSizeGB=${TEST_CACHE_SIZE_GB}`,
      ],
      launchTimeout: TEST_LAUNCH_TIMEOUT_MS,
    });
  });

  it('keeps whatever the spec set itself', () => {
    const own = {
      args: ['--nounixsocket', '--wiredTigerCacheSizeGB', '1', '--wiredTigerEngineConfigString=x'],
      launchTimeout: 5000,
    };
    expect(withTestDefaults(own)).toEqual(own);
    expect(own.args).toHaveLength(4);
  });

  it('adds no WiredTiger flags to another storage engine', () => {
    expect(withTestDefaults({ storageEngine: 'inMemory' }).args).toEqual([]);
  });

  describe('a plain MongoMemoryServer.create()', () => {
    let server;
    beforeAll(async () => {
      server = await MongoMemoryServer.create();
    });
    afterAll(async () => {
      await server?.stop();
    });

    it('starts mongod with the test defaults applied', () => {
      const args = server.instanceInfo.instance.prepareCommandArgs();
      expect(args).toContain(`--wiredTigerEngineConfigString=${TEST_ENGINE_CONFIG}`);
      expect(args).toContain(`--wiredTigerCacheSizeGB=${TEST_CACHE_SIZE_GB}`);
      expect(server.instanceInfo.instance.instanceOpts.launchTimeout).toBe(TEST_LAUNCH_TIMEOUT_MS);
    });

    it('leaves a dbPath far below the stock ~200 MB of preallocated journal', () => {
      // The stock mongod 8 dbPath measures 201 MB right after start; with the
      // defaults it measures ~11 MB. 50 MB leaves room for engine growth.
      expect(sizeOf(server.instanceInfo.dbPath)).toBeLessThan(50 * 1024 * 1024);
    });
  });
});
