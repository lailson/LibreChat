require('dotenv').config({ quiet: true });
const path = require('node:path');
const mongoose = require('mongoose');
const { createModels, createMethods, logger } = require('@librechat/data-schemas');

// A failed parser, connection or query must never print submitted config or credentials.
logger.silent = true;
const { runRolePolicyBackfill } = require('@librechat/api/roles');

const { loadRolePolicy } = require('./role-policy');

/** Static, user-safe messages for failures the operator can act on. */
const MESSAGES = {
  ROLE_POLICY_CONFIG_MISSING:
    'Role policy backfill failed: librechat.yaml not found; set CONFIG_PATH to the deployed file.',
  ROLE_POLICY_BOOT_MISMATCH:
    'Role policy backfill failed: base roles do not match this configuration; boot this application version with it first.',
};

/** Redis is the only cache shared with running writers, so only it can be evicted from here. */
function sharedRoleCache(env) {
  if (env.USE_REDIS !== 'true') {
    return undefined;
  }
  require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
  return require('~/cache/getLogStores');
}

async function main(args = process.argv.slice(2), env = process.env) {
  const getCache = sharedRoleCache(env);
  if (!getCache) {
    console.error(
      'Role cache is in-process: application writers must be stopped during --execute and restarted afterwards.',
    );
  }
  const methods = createMethods(mongoose, { getCache });
  await runRolePolicyBackfill(args, env.LIBRECHAT_CLI_TENANT_ID, {
    connect: async () => {
      if (!env.MONGO_URI) {
        throw new Error('MONGO_URI is required');
      }
      await mongoose.connect(env.MONGO_URI, { autoIndex: false, autoCreate: false });
      createModels(mongoose);
    },
    disconnect: () => mongoose.disconnect(),
    loadPolicy: () => loadRolePolicy(methods, env),
    reconcile: methods.reconcileRolePolicy,
    log: (line) => console.log(line),
  });
  return Boolean(getCache);
}

if (require.main === module) {
  main()
    .then((sharedCache) => {
      // The shared Redis client keeps the event loop alive after a successful run.
      if (sharedCache) {
        process.exit(0);
      }
    })
    .catch((error) => {
      console.error(
        MESSAGES[error?.code] ??
          'Role policy backfill failed; verify tenant, flags, local configuration and database availability.',
      );
      process.exit(1);
    });
}

module.exports = { main };
