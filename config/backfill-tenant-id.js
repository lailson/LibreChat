require('dotenv').config({ quiet: true });
const mongoose = require('mongoose');
const { randomUUID } = require('node:crypto');
const { CacheKeys } = require('librechat-data-provider');
const { backfillTenantId, TenantBackfillError, logger } = require('@librechat/data-schemas');

function requireRedis(env) {
  const prefix = env.REDIS_KEY_PREFIX_VAR ? env[env.REDIS_KEY_PREFIX_VAR] : env.REDIS_KEY_PREFIX;
  const forced = (env.FORCED_IN_MEMORY_CACHE_NAMESPACES ?? '').split(',').map((key) => key.trim());
  if (
    env.USE_REDIS !== 'true' ||
    !env.REDIS_URI?.trim() ||
    !prefix?.trim() ||
    (env.REDIS_KEY_PREFIX_VAR && env.REDIS_KEY_PREFIX) ||
    forced.includes(CacheKeys.AUTH_USER_DOC)
  ) {
    throw new Error('Execute requires Redis and an explicit auth cache namespace');
  }
  return prefix;
}

function createCacheAccess(store) {
  const {
    invalidateCachedAuthUserDoc,
    buildAuthUserDocReverseIndexKey,
    AUTH_USER_DOC_CACHE_TTL_MS,
  } = require('@librechat/api');
  store.throwOnErrors = true;
  const verifyCache = async () => {
    const key = `tenant-backfill:${randomUUID()}`;
    const value = randomUUID();
    try {
      await store.set(key, value, AUTH_USER_DOC_CACHE_TTL_MS);
      if ((await store.get(key)) !== value) {
        throw new Error('Auth cache probe failed');
      }
    } finally {
      await store.delete(key);
    }
  };
  return {
    verifyCache,
    invalidateUsers: async (ids) => {
      for (const userId of ids) {
        const reverse = buildAuthUserDocReverseIndexKey(userId);
        const keys = (await store.get(reverse)) ?? [];
        if (!Array.isArray(keys) || keys.some((key) => typeof key !== 'string')) {
          throw new Error('Invalid auth cache reverse index');
        }
        await invalidateCachedAuthUserDoc(store, { userId });
        // The shared invalidator is best effort: independently verify its postconditions.
        if ((await store.get(reverse)) !== undefined) {
          throw new Error('Auth cache invalidation failed');
        }
        for (const key of keys) {
          if ((await store.get(key)) !== undefined) {
            throw new Error('Auth cache invalidation failed');
          }
        }
      }
      await verifyCache();
    },
  };
}

function runtime(env, dryRun) {
  const { standardCache, cacheConfig, keyvRedisClient } = require('@librechat/api');
  if (
    !dryRun &&
    (!cacheConfig.USE_REDIS ||
      !keyvRedisClient ||
      cacheConfig.REDIS_URI !== env.REDIS_URI ||
      cacheConfig.REDIS_KEY_PREFIX !== requireRedis(env) ||
      cacheConfig.FORCED_IN_MEMORY_CACHE_NAMESPACES.includes(CacheKeys.AUTH_USER_DOC))
  ) {
    throw new Error('Redis runtime does not match the requested namespace');
  }
  return {
    connection: mongoose.connection,
    connect: async () => {
      if (!process.env.MONGO_URI) {
        throw new Error('MONGO_URI is required');
      }
      await mongoose.connect(process.env.MONGO_URI, {
        autoIndex: false,
        autoCreate: false,
        readPreference: 'primary',
      });
    },
    disconnect: () => mongoose.disconnect(),
    ...(!dryRun ? createCacheAccess(standardCache(CacheKeys.AUTH_USER_DOC)) : {}),
    log: (line) => console.log(line),
  };
}

async function main(args = process.argv.slice(2), env = process.env, dependencies) {
  const tenantId = env.LIBRECHAT_CLI_TENANT_ID;
  if (!tenantId || tenantId === '__SYSTEM__' || !/^[-a-zA-Z0-9_.]{1,128}$/.test(tenantId)) {
    throw new Error('A valid tenant ID is required');
  }
  let dryRun = true;
  let batchSize = 500;
  let idLimit = 20;
  for (const arg of args) {
    if (arg === '--execute') {
      dryRun = false;
    } else if (arg === '--dry-run') {
      continue;
    } else if (/^--batch-size=[1-9][0-9]*$/.test(arg)) {
      batchSize = Number(arg.slice('--batch-size='.length));
    } else if (/^--id-limit=[1-9][0-9]*$/.test(arg)) {
      idLimit = Number(arg.slice('--id-limit='.length));
    } else {
      throw new Error('Invalid backfill arguments');
    }
  }
  if (
    (args.includes('--execute') && args.includes('--dry-run')) ||
    !Number.isSafeInteger(batchSize) ||
    !Number.isSafeInteger(idLimit) ||
    idLimit > 1000
  ) {
    throw new Error('Invalid backfill arguments');
  }
  if (!dryRun) {
    requireRedis(env);
  }
  const { runWithTenantCli } = require('@librechat/api');
  return runWithTenantCli(tenantId, async () => {
    const deps = dependencies ?? runtime(env, dryRun);
    try {
      await deps.connect();
      if (!dryRun) {
        try {
          if (!deps.verifyCache) {
            throw new Error('Cache probe is required');
          }
          await deps.verifyCache();
        } catch {
          throw new TenantBackfillError('users', 'cache');
        }
      }
      const result = await backfillTenantId(deps.connection, {
        tenantId: env.LIBRECHAT_CLI_TENANT_ID,
        dryRun,
        batchSize,
        idLimit,
        invalidateUsers: deps.invalidateUsers,
      });
      deps.log(
        `mode=${dryRun ? 'dry-run' : 'execute'} id_sample_limit=${idLimit} before / updated / after / conflicts / duplicate_entries`,
      );
      for (const row of result.collections) {
        deps.log(
          `${row.collection}${row.excluded ? ' [read-only]' : ''}: ${row.before} / ${row.updated} / ${row.after} / ${row.conflicts} / ${row.duplicates}`,
        );
        for (const id of row.conflictIds) {
          deps.log(`${row.collection}: conflict_id=${id}`);
        }
        for (const id of row.duplicateIds) {
          deps.log(`${row.collection}: duplicate_id=${id}`);
        }
      }
      return result.ok ? 0 : 1;
    } catch (error) {
      if (error instanceof TenantBackfillError) {
        deps.log(error.message);
        return 1;
      }
      throw error;
    } finally {
      await deps.disconnect();
    }
  });
}

if (require.main === module) {
  // Imported cache infrastructure otherwise logs raw operational errors itself.
  logger.silent = true;
  main().then(
    (code) => process.exit(code),
    () => {
      // Driver and cache errors can contain credentials or document values.
      console.error(
        'Tenant backfill failed; check tenant, arguments, connection and cache availability.',
      );
      process.exit(1);
    },
  );
}

module.exports = { main, createCacheAccess };
