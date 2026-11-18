/**
 * Lighter, more patient mongod for every MongoMemoryServer a spec starts,
 * shared by every backend workspace (api, config, packages/api,
 * packages/data-schemas).
 *
 * A default mongod 8 preallocates two 100 MB WiredTiger journal files
 * (WiredTigerLog + WiredTigerPreplog) in its dbPath, which mongodb-memory-server
 * puts under `os.tmpdir()`. Where /tmp is tmpfs that is ~200 MB of RAM per
 * suite, charged to the runner's cgroup, and a spec killed mid-run (SIGKILL,
 * --forceExit, a failed launch kept "for investigation") never removes it. On
 * 09-10/11/2026 that filled /tmp to 95%: mongod hit fassert on writes, and
 * every launch spent its time zero-filling 200 MB, so `beforeAll` hooks around
 * `MongoMemoryServer.create()` went past their timeout under load.
 *
 * With a 10 MB journal and no preallocation the dbPath of a fresh mongod is
 * ~11 MB instead of ~201 MB. The WiredTiger cache gets the 0.25 GB floor: a
 * suite stores kilobytes, while the default (half of the cgroup limit minus
 * 1 GB) lets each concurrent mongod claim gigabytes the jest heaps need.
 *
 * Applied at `MongoInstance.prototype.start`, the one place every
 * MongoMemoryServer and MongoMemoryReplSet member passes through, so the
 * suites keep their plain `MongoMemoryServer.create()`. Anything a spec sets
 * itself wins: a spec passing its own `--wiredTigerEngineConfigString`,
 * `--wiredTigerCacheSizeGB`, `launchTimeout` or a non-WiredTiger
 * `storageEngine` keeps exactly what it asked for. A `--storageEngine` in args
 * also stops the WiredTiger flags, though MongoInstance still emits its own
 * `--storageEngine <option>` before the args: the option is the supported way.
 *
 * The patch goes in through a `jest.mock` factory, not an eager require: only a
 * spec that loads mongodb-memory-server pays for loading it (~300 ms with the
 * driver), and a spec that calls `jest.resetModules()` gets the factory, and the
 * patch, again on its next require.
 *
 * MONGOMS_TMPDIR=<absolute dir> creates the dbPaths (and replica-set keyfile
 * dirs) there instead of `os.tmpdir()`, creating the dir if missing. Not TMPDIR: that would also move Jest's
 * transform cache, which then starts cold on every CI job; and setting TMPDIR
 * from here does nothing, since a spec's `process.env` is Jest's copy, not the
 * one `os.tmpdir()` reads.
 *
 * Set MONGOMS_TEST_DEFAULTS=false to start the stock mongod while debugging.
 * MONGOMS_TMPDIR still applies then: debugging must not refill the tmpfs.
 */
const fs = require('fs');
const path = require('path');

const TEST_ENGINE_CONFIG = 'log=(file_max=10MB,prealloc=false)';
const TEST_CACHE_SIZE_GB = '0.25';
/** Over the library's 10 s default, under the 30 s hook timeout of every workspace. */
const TEST_LAUNCH_TIMEOUT_MS = 20000;
const CORE = 'mongodb-memory-server-core';
/** MongoInstance ignores a launchTimeout under this and falls back to its 10 s. */
const MIN_LAUNCH_TIMEOUT_MS = 1000;

/**
 * @param {string[]} args
 * @param {string} flag
 * @returns {string | undefined} the flag's value, `''` when it has none, `undefined` when absent
 */
function flagValue(args, flag) {
  const index = args.findIndex((arg) => arg === flag || arg.startsWith(`${flag}=`));
  if (index === -1) {
    return undefined;
  }
  const arg = args[index];
  return arg === flag ? (args[index + 1] ?? '') : arg.slice(flag.length + 1);
}

/**
 * Returns the instance options with the test defaults filled in, leaving every
 * value the caller set untouched.
 * @param {{ args?: string[]; storageEngine?: string; launchTimeout?: number }} instanceOpts
 */
function withTestDefaults(instanceOpts) {
  const args = [...(instanceOpts.args ?? [])];
  const engine = flagValue(args, '--storageEngine') ?? instanceOpts.storageEngine ?? 'wiredTiger';
  if (engine === 'wiredTiger' && flagValue(args, '--wiredTigerEngineConfigString') === undefined) {
    args.push(`--wiredTigerEngineConfigString=${TEST_ENGINE_CONFIG}`);
  }
  if (engine === 'wiredTiger' && flagValue(args, '--wiredTigerCacheSizeGB') === undefined) {
    args.push(`--wiredTigerCacheSizeGB=${TEST_CACHE_SIZE_GB}`);
  }
  return {
    ...instanceOpts,
    args,
    launchTimeout:
      instanceOpts.launchTimeout >= MIN_LAUNCH_TIMEOUT_MS
        ? instanceOpts.launchTimeout
        : TEST_LAUNCH_TIMEOUT_MS,
  };
}

/**
 * Patches one loaded copy of the core package: `MongoInstance.prototype.start`
 * and, with MONGOMS_TMPDIR, the `createTmpDir` its servers call through
 * `utils` at call time.
 * @param {object} core the package's exports
 * @param {{ createTmpDir: (prefix: string, atPath?: string) => Promise<string> }} utils
 */
function mockApplyTestDefaults(core, utils) {
  if (typeof utils?.createTmpDir !== 'function') {
    if (process.env.MONGOMS_TMPDIR) {
      throw new Error(
        `${CORE}/lib/util/utils no longer exports createTmpDir; MONGOMS_TMPDIR needs it`,
      );
    }
  } else if (!utils.createTmpDir.__testDefaults) {
    const createTmpDir = utils.createTmpDir;
    // The base is read at call time, so a spec that changes MONGOMS_TMPDIR
    // gets the current one; unset, createTmpDir keeps its os.tmpdir().
    const createTmpDirOnDisk = (prefix, atPath) => createTmpDir(prefix, atPath ?? mongoTmpBase());
    createTmpDirOnDisk.__testDefaults = true;
    utils.createTmpDir = createTmpDirOnDisk;
    // A getter-only export would ignore the assignment without a word.
    if (utils.createTmpDir !== createTmpDirOnDisk) {
      throw new Error(
        `${CORE}/lib/util/utils.createTmpDir cannot be replaced; MONGOMS_TMPDIR needs it`,
      );
    }
  }
  if (process.env.MONGOMS_TEST_DEFAULTS === 'false') {
    return core;
  }
  const { MongoInstance } = core;
  if (typeof MongoInstance?.prototype?.start !== 'function') {
    throw new Error(`${CORE} no longer exports MongoInstance.prototype.start`);
  }
  if (MongoInstance.prototype.start.__testDefaults) {
    return core;
  }
  const start = MongoInstance.prototype.start;
  const startWithTestDefaults = function startWithTestDefaults() {
    this.instanceOpts = withTestDefaults(this.instanceOpts ?? {});
    return start.call(this);
  };
  startWithTestDefaults.__testDefaults = true;
  MongoInstance.prototype.start = startWithTestDefaults;
  return core;
}

/**
 * MONGOMS_TMPDIR, created if missing. Must be absolute: each workspace's jest
 * runs from its own cwd, so a relative one would scatter dbPaths across them.
 * @returns {string | undefined}
 */
function mongoTmpBase() {
  const base = process.env.MONGOMS_TMPDIR;
  if (!base) {
    return undefined;
  }
  if (!path.isAbsolute(base)) {
    throw new Error(`MONGOMS_TMPDIR must be an absolute path, got "${base}"`);
  }
  fs.mkdirSync(base, { recursive: true });
  return base;
}

/**
 * Where `name` resolves, from here or from `from`; undefined when it does not.
 * Throws on anything but MODULE_NOT_FOUND.
 * @param {string} name
 * @param {string} [from]
 */
function resolveFrom(name, from) {
  try {
    return from ? require.resolve(name, { paths: [from] }) : require.resolve(name);
  } catch (error) {
    if (error.code === 'MODULE_NOT_FOUND') {
      return undefined;
    }
    throw error;
  }
}

/**
 * False only for a workspace without mongodb-memory-server. The core is not a
 * declared dependency: it resolves from here because the lockfile hoists it to
 * the root, so a nested copy must fail loudly, not run the stock mongod.
 */
function hasCore() {
  if (resolveFrom(CORE)) {
    // jest.mock targets the root copy, and its factory never runs for another
    // one, so this check cannot live there. Specs reach the core from their
    // workspace (the jest cwd) or through mongodb-memory-server, which itself
    // may resolve from here or from the workspace; a nested copy on any of
    // those paths would run the stock mongod.
    const root = require.resolve(CORE);
    const wrappers = [undefined, process.cwd()]
      .map((from) => resolveFrom('mongodb-memory-server/package.json', from))
      .filter(Boolean)
      .map((pkg) => path.dirname(pkg));
    for (const from of [process.cwd(), ...wrappers]) {
      const copy = require.resolve(CORE, { paths: [from] });
      if (copy !== root) {
        throw new Error(`${CORE} is nested at ${copy}; the test defaults patch only ${root}`);
      }
    }
    return true;
  }
  if (resolveFrom('mongodb-memory-server')) {
    throw new Error(
      `${CORE} is not hoisted to the root node_modules; the test defaults cannot reach it`,
    );
  }
  return false;
}

if (typeof jest !== 'undefined' && hasCore()) {
  // Literal name and `mock*` references only, so the call would also survive
  // babel-plugin-jest-hoist if this file is ever transformed.
  jest.mock('mongodb-memory-server-core', () =>
    mockApplyTestDefaults(
      jest.requireActual('mongodb-memory-server-core'),
      jest.requireActual('mongodb-memory-server-core/lib/util/utils'),
    ),
  );
}

module.exports = {
  withTestDefaults,
  TEST_ENGINE_CONFIG,
  TEST_CACHE_SIZE_GB,
  TEST_LAUNCH_TIMEOUT_MS,
};
