require('dotenv').config();
process.env.MONGO_AUTO_INDEX = 'false';
process.env.MONGO_AUTO_CREATE = 'false';
const mongoose = require('mongoose');
const { logger, migrateTenantIndexes } = require('@librechat/data-schemas');
const connect = require('./connect');

const CLEANUP_TIMEOUT_MS = 5000;

/** Resolves `false` instead of waiting past `ms`, so a stalled cleanup cannot block the exit. */
const withTimeout = (promise, ms) =>
  Promise.race([
    promise.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), ms).unref()),
  ]);

/** Ends winston and waits for its file transports to flush the final migration lines. */
const flushLogger = () =>
  new Promise((resolve) => {
    logger.on('finish', resolve);
    logger.end();
  });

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
    try {
      if (!(await withTimeout(mongoose.disconnect(), CLEANUP_TIMEOUT_MS))) {
        console.error(`MongoDB disconnect did not finish within ${CLEANUP_TIMEOUT_MS} ms`);
        process.exitCode = 1;
      }
    } catch (error) {
      console.error('Failed to disconnect from MongoDB:', error);
      process.exitCode = 1;
    }
    await withTimeout(flushLogger(), CLEANUP_TIMEOUT_MS);
    /**
     * Exit explicitly: importing @librechat/api opens an ioredis client when USE_REDIS is set,
     * and LeaderElection's SIGTERM handler keeps the process alive past `timeout`. Without
     * this the migration finishes but the process never ends.
     */
    process.exit();
  }
})();
