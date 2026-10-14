require('dotenv').config();
process.env.MONGO_AUTO_INDEX = 'false';
process.env.MONGO_AUTO_CREATE = 'false';
const mongoose = require('mongoose');
const { migrateTenantIndexes } = require('@librechat/data-schemas');
const connect = require('./connect');

/**
 * Importing @librechat/api installs LeaderElection's SIGTERM/SIGINT handlers, which only resign
 * leadership and keep the process alive. This one-shot script never takes leadership, so restore
 * Node's default termination: `timeout` and Ctrl-C must be able to stop a stalled migration.
 */
process.removeAllListeners('SIGTERM');
process.removeAllListeners('SIGINT');

(async () => {
  try {
    await connect();
    const result = await migrateTenantIndexes(mongoose.connection, {
      dryRun: process.argv.includes('--dry-run'),
    });
    process.exitCode = result.errors.length > 0 ? 1 : 0;
  } catch (error) {
    console.error('Tenant index migration failed:', error);
    process.exitCode = 1;
  } finally {
    /**
     * Exit explicitly instead of disconnecting: with USE_REDIS set, importing @librechat/api leaves
     * an ioredis client open, so the process would never end on its own. Every migration write has
     * been awaited by now.
     */
    process.exit(process.exitCode ?? 1);
  }
})();
