const path = require('path');
const mongoose = require('mongoose');
const { runWithTenantCli } = require('@librechat/api');
const { User } = require('@librechat/data-schemas').createModels(mongoose);
require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const { askQuestion, silentExit } = require('./helpers');
const connect = require('./connect');

async function main(env = process.env) {
  return runWithTenantCli(env.LIBRECHAT_CLI_TENANT_ID, () =>
    resetTerms(env.LIBRECHAT_CLI_TENANT_ID),
  );
}

async function resetTerms(tenantId) {
  await connect();

  console.purple('--------------------------');
  console.purple('Reset terms acceptance');
  console.purple('--------------------------');

  console.yellow(`This will reset the terms acceptance for all users in tenant ${tenantId}.`);
  const confirm = await askQuestion('Are you sure you want to proceed? (y/n): ');

  if (confirm.toLowerCase() !== 'y') {
    console.yellow('Operation cancelled.');
    silentExit(0);
  }

  try {
    const result = await User.updateMany(
      {},
      { $set: { termsAccepted: false, termsAcceptedAt: null } },
    );
    console.green(`Updated ${result.modifiedCount} user(s).`);
  } catch (error) {
    console.red('Error resetting terms acceptance:', error);
    silentExit(1);
  }

  silentExit(0);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
module.exports = { main };

if (require.main === module)
  process.on('uncaughtException', (err) => {
    if (!err.message.includes('fetch failed')) {
      console.error('There was an uncaught error:');
      console.error(err);
    }

    if (err.message.includes('fetch failed')) {
      return;
    } else {
      process.exit(1);
    }
  });
