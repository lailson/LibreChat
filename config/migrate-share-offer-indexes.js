require('dotenv').config();
process.env.MONGO_AUTO_INDEX = 'false';
process.env.MONGO_AUTO_CREATE = 'false';
const mongoose = require('mongoose');
const { createModels, migrateShareOfferIndexes } = require('@librechat/data-schemas');
const connect = require('./connect');

(async () => {
  try {
    await connect();
    createModels(mongoose);
    await migrateShareOfferIndexes(mongoose);
  } catch (error) {
    console.error('Share offer index migration failed', error);
    process.exitCode = 1;
  } finally {
    process.exit(process.exitCode ?? 0);
  }
})();
