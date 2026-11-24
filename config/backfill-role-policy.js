require('dotenv').config({ quiet: true });
const path = require('node:path');
const mongoose = require('mongoose');
const { createModels, createMethods, logger } = require('@librechat/data-schemas');

// A failed parser, connection or query must never print submitted config or credentials.
logger.silent = true;
const { runRolePolicyBackfill } = require('@librechat/api/roles');

const { loadRolePolicy, usesSharedRoleCache, closeSharedRoleCache } = require('./role-policy');

/** Static, user-safe messages for failures the operator can act on. */
const MESSAGES = {
  ROLE_POLICY_CONFIG_MISSING:
    'Role policy backfill failed: librechat.yaml not found; set CONFIG_PATH to the deployed file.',
  ROLE_POLICY_BOOT_MISMATCH:
    'Role policy backfill failed: base roles do not match this configuration; boot this application version with it first.',
};

/** Codes whose message is built only from validated input and may be shown as is. */
const SAFE_MESSAGES = new Set(['ROLE_POLICY_UNKNOWN_APPROVALS']);

/** Grace period for a handle outside our control before the process is ended anyway. */
const EXIT_GRACE_MS = 5000;

/** Redis is the only cache shared with running writers, so only it can be evicted from here. */
function sharedRoleCache(env) {
  if (!usesSharedRoleCache(env)) {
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
  try {
    await runRolePolicyBackfill(args, env.LIBRECHAT_CLI_TENANT_ID, {
      connect: async () => {
        if (!env.MONGO_URI) {
          throw new Error('MONGO_URI is required');
        }
        await mongoose.connect(env.MONGO_URI, { autoIndex: false, autoCreate: false });
        createModels(mongoose);
      },
      disconnect: () => mongoose.disconnect(),
      loadPolicy: () => loadRolePolicy(methods, env.LIBRECHAT_CLI_TENANT_ID, env),
      reconcile: methods.reconcileRolePolicy,
      log: (line) => console.log(line),
    });
  } finally {
    if (getCache) {
      await closeSharedRoleCache(require('@librechat/api'));
    }
  }
}

function failureMessage(error) {
  if (SAFE_MESSAGES.has(error?.code)) {
    return `Role policy backfill failed: ${error.message}`;
  }
  return (
    MESSAGES[error?.code] ??
    'Role policy backfill failed; verify tenant, flags, local configuration and database availability.'
  );
}

if (require.main === module) {
  main()
    .catch((error) => {
      console.error(failureMessage(error));
      process.exitCode = 1;
    })
    .finally(() => {
      // Ends naturally once connections close, so buffered stdout is flushed; the unref'd
      // timer only fires if some handle outside our control would keep the process alive.
      setTimeout(() => process.exit(), EXIT_GRACE_MS).unref();
    });
}

module.exports = { main };
