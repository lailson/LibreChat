require('dotenv').config({ quiet: true });
const mongoose = require('mongoose');
const { CacheKeys } = require('librechat-data-provider');
const { backfillTenantId, logger } = require('@librechat/data-schemas');

function runtime() {
  const { invalidateCachedAuthUserDoc, standardCache } = require('@librechat/api');
  const store = standardCache(CacheKeys.AUTH_USER_DOC);
  return {
    connection: mongoose.connection,
    connect: async () => {
      if (!process.env.MONGO_URI) {
        throw new Error('MONGO_URI is required');
      }
      await mongoose.connect(process.env.MONGO_URI, { autoIndex: false, autoCreate: false });
    },
    disconnect: () => mongoose.disconnect(),
    invalidateUsers: async (ids) => {
      for (const userId of ids) {
        await invalidateCachedAuthUserDoc(store, { userId });
      }
    },
    log: (line) => console.log(line),
  };
}

async function main(args = process.argv.slice(2), env = process.env, dependencies) {
  if (!env.LIBRECHAT_CLI_TENANT_ID) {
    throw new Error('A valid tenant ID is required');
  }
  const { runWithTenantCli } = require('@librechat/api');
  return runWithTenantCli(env.LIBRECHAT_CLI_TENANT_ID, async () => {
    let dryRun = true;
    let batchSize = 500;
    for (const arg of args) {
      if (arg === '--execute') {
        dryRun = false;
      } else if (arg === '--dry-run') {
        continue;
      } else if (/^--batch-size=[1-9][0-9]*$/.test(arg)) {
        batchSize = Number(arg.slice('--batch-size='.length));
      } else {
        throw new Error('Invalid backfill arguments');
      }
    }
    if (
      (args.includes('--execute') && args.includes('--dry-run')) ||
      !Number.isSafeInteger(batchSize)
    ) {
      throw new Error('Invalid backfill arguments');
    }
    const deps = dependencies ?? runtime();
    try {
      await deps.connect();
      const result = await backfillTenantId(deps.connection, {
        tenantId: env.LIBRECHAT_CLI_TENANT_ID,
        dryRun,
        batchSize,
        invalidateUsers: deps.invalidateUsers,
      });
      deps.log(`mode=${dryRun ? 'dry-run' : 'execute'} before / updated / after / conflicts`);
      for (const row of result.collections) {
        deps.log(
          `${row.collection}: ${row.before} / ${row.updated} / ${row.after} / ${row.conflicts}`,
        );
        for (const id of row.conflictIds) {
          deps.log(`${row.collection}: conflict_id=${id}`);
        }
      }
      return result.ok ? 0 : 1;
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

module.exports = { main };
