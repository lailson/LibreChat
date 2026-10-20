require('dotenv').config();
process.env.MONGO_AUTO_INDEX = 'false';
process.env.MONGO_AUTO_CREATE = 'false';
const mongoose = require('mongoose');
const { migrateTenantIndexes } = require('@librechat/data-schemas');
const connect = require('./connect');

/**
 * Defensive: LeaderElection used to install SIGTERM/SIGINT handlers at import that only resigned
 * and kept the process alive. It now installs them only while holding leadership, which this
 * one-shot script never takes; clearing them still guarantees Node's default termination, so
 * `timeout` and Ctrl-C can stop a stalled migration whatever an import registers.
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
     * an ioredis client open, so the process would never end on its own. Once the migration
     * returns or throws, every write it started has been awaited. Killing the
     * script mid-run stops the client only: an index build already started keeps running on the
     * server, and a rerun right away can report it as in progress.
     */
    process.exit(process.exitCode ?? 1);
  }
})();
