require('dotenv').config({ quiet: true });
const mongoose = require('mongoose');
const { createModels, createMethods, logger } = require('@librechat/data-schemas');

// A failed parser, connection or query must never print submitted config or credentials.
logger.silent = true;
const { runRolePolicyBackfill } = require('@librechat/api/roles');

const { loadRolePolicy } = require('./role-policy');

async function main(args = process.argv.slice(2), env = process.env) {
  const methods = createMethods(mongoose);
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
}

if (require.main === module) {
  main().catch(() => {
    console.error(
      'Role policy backfill failed; verify tenant, flags, local configuration and database availability.',
    );
    process.exitCode = 1;
  });
}

module.exports = { main };
