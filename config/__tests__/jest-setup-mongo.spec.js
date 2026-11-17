const os = require('os');
const fs = require('fs');
const path = require('path');
const { MongoMemoryServer } = require('mongodb-memory-server');
const {
  withTestDefaults,
  TEST_ENGINE_CONFIG,
  TEST_CACHE_SIZE_GB,
  TEST_LAUNCH_TIMEOUT_MS,
} = require('../jest.setup.mongo.cjs');

/** Bytes under a directory, following no links; mongod deletes files as it runs. */
function sizeOf(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') {
      return 0;
    }
    throw error;
  }
  return entries.reduce((total, entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return total + sizeOf(full);
    }
    if (!entry.isFile()) {
      return total;
    }
    const stat = fs.statSync(full, { throwIfNoEntry: false });
    return total + (stat?.size ?? 0);
  }, 0);
}

describe('jest.setup.mongo defaults', () => {
  it('replaces a launchTimeout MongoInstance would ignore', () => {
    expect(withTestDefaults({ launchTimeout: 0 }).launchTimeout).toBe(TEST_LAUNCH_TIMEOUT_MS);
    expect(withTestDefaults({ launchTimeout: 999 }).launchTimeout).toBe(TEST_LAUNCH_TIMEOUT_MS);
  });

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

  it('adds no WiredTiger flags when args name another engine', () => {
    // MongoMemoryServer always fills storageEngine with wiredTiger, so args
    // naming another engine must not get flags that engine rejects.
    const args = ['--storageEngine', 'inMemory'];
    expect(withTestDefaults({ storageEngine: 'wiredTiger', args }).args).toEqual(args);
    expect(withTestDefaults({ args: ['--storageEngine=inMemory'] }).args).toHaveLength(1);
  });

  // MONGOMS_TEST_DEFAULTS=false is the documented way to debug with a stock
  // mongod; the integration half would then assert defaults it switched off.
  // A debug switch, not debt: CI never sets it, so it stays out of the
  // workflow's grep for skipped specs.
  const debuggingStockMongod = process.env.MONGOMS_TEST_DEFAULTS === 'false';
  const describeApplied = debuggingStockMongod ? xdescribe : describe;

  describeApplied('the patch', () => {
    it('comes back after jest.resetModules()', () => {
      jest.resetModules();
      const { MongoInstance } = require('mongodb-memory-server-core');
      expect(MongoInstance.prototype.start.__testDefaults).toBe(true);
    });
  });

  // Exercised here whatever the caller's env, so the redirect is proven
  // locally too, not only where CI sets MONGOMS_TMPDIR; it also holds while
  // debugging with MONGOMS_TEST_DEFAULTS=false.
  describe('MONGOMS_TMPDIR', () => {
    const previous = process.env.MONGOMS_TMPDIR;
    let base;
    let server;
    beforeAll(async () => {
      // Under the caller's MONGOMS_TMPDIR when there is one (CI's disk), not
      // the tmpfs /tmp the setup exists to avoid.
      const parent = previous || os.tmpdir();
      fs.mkdirSync(parent, { recursive: true });
      base = fs.mkdtempSync(path.join(parent, 'mongoms-tmpdir-'));
      process.env.MONGOMS_TMPDIR = base;
      jest.resetModules();
      const { MongoMemoryServer: Fresh } = require('mongodb-memory-server');
      server = await Fresh.create();
    });
    afterAll(async () => {
      await server?.stop();
      if (previous === undefined) {
        delete process.env.MONGOMS_TMPDIR;
      } else {
        process.env.MONGOMS_TMPDIR = previous;
      }
      jest.resetModules();
      fs.rmSync(base, { recursive: true, force: true });
    });

    it('creates the dbPath under it', () => {
      expect(server.instanceInfo.dbPath.startsWith(base + path.sep)).toBe(true);
    });
  });

  describeApplied('a plain MongoMemoryServer.create()', () => {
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

    it('creates the dbPath under MONGOMS_TMPDIR when it is set', () => {
      const base = process.env.MONGOMS_TMPDIR;
      const expected = path.resolve(base || os.tmpdir()) + path.sep;
      expect(server.instanceInfo.dbPath.startsWith(expected)).toBe(true);
    });
  });
});
