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
 * `storageEngine` keeps exactly what it asked for.
 *
 * Set MONGOMS_TEST_DEFAULTS=false to start the stock mongod while debugging.
 */
const TEST_ENGINE_CONFIG = 'log=(file_max=10MB,prealloc=false)';
const TEST_CACHE_SIZE_GB = '0.25';
/** Over the library's 10 s default, under the 30 s hook timeout of api and config. */
const TEST_LAUNCH_TIMEOUT_MS = 20000;

/** @param {string[]} args @param {string} flag */
function hasFlag(args, flag) {
  return args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
}

/**
 * Returns the instance options with the test defaults filled in, leaving every
 * value the caller set untouched.
 * @param {{ args?: string[]; storageEngine?: string; launchTimeout?: number }} instanceOpts
 */
function withTestDefaults(instanceOpts) {
  const args = [...(instanceOpts.args ?? [])];
  const wiredTiger =
    instanceOpts.storageEngine == null || instanceOpts.storageEngine === 'wiredTiger';
  if (wiredTiger && !hasFlag(args, '--wiredTigerEngineConfigString')) {
    args.push(`--wiredTigerEngineConfigString=${TEST_ENGINE_CONFIG}`);
  }
  if (wiredTiger && !hasFlag(args, '--wiredTigerCacheSizeGB')) {
    args.push(`--wiredTigerCacheSizeGB=${TEST_CACHE_SIZE_GB}`);
  }
  return {
    ...instanceOpts,
    args,
    launchTimeout: instanceOpts.launchTimeout ?? TEST_LAUNCH_TIMEOUT_MS,
  };
}

function loadMongoInstance() {
  try {
    return require('mongodb-memory-server-core').MongoInstance;
  } catch {
    // Workspace without mongodb-memory-server: nothing to tune.
    return undefined;
  }
}

const MongoInstance =
  process.env.MONGOMS_TEST_DEFAULTS === 'false' ? undefined : loadMongoInstance();

if (MongoInstance && !MongoInstance.prototype.start.__testDefaults) {
  const start = MongoInstance.prototype.start;
  const startWithTestDefaults = function startWithTestDefaults() {
    this.instanceOpts = withTestDefaults(this.instanceOpts ?? {});
    return start.call(this);
  };
  startWithTestDefaults.__testDefaults = true;
  MongoInstance.prototype.start = startWithTestDefaults;
}

module.exports = {
  withTestDefaults,
  TEST_ENGINE_CONFIG,
  TEST_CACHE_SIZE_GB,
  TEST_LAUNCH_TIMEOUT_MS,
};
