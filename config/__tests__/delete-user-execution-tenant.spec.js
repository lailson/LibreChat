const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
let complete;

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('~/cache/getLogStores', () => jest.fn());
jest.mock('~/server/services/Config', () => ({ getAppConfig: jest.fn(async () => ({})) }));
jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  waitForKeyvRedisClient: jest.fn(async () => {
    throw new Error('offline test');
  }),
  createStreamServices: jest.fn(() => ({ isRedis: false })),
  revokeUserCodeEnvironmentWorkers: jest.fn(async () => {}),
}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  askQuestion: async () => 'y',
  silentExit: (code) => complete(code),
}));

describe('delete-user execution across tenants', () => {
  let server;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  it('deletes A and its balance and transaction while preserving B', async () => {
    const db = mongoose.connection.db;
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    await db.collection('users').insertMany([
      { _id: b, email: 'same@example.test', tenantId: 'tenant-b' },
      { _id: a, email: 'same@example.test', tenantId: 'tenant-a' },
    ]);
    await db.collection('balances').insertMany([
      { user: a, tenantId: 'tenant-a', tokenCredits: 10 },
      { user: b, tenantId: 'tenant-b', tokenCredits: 20 },
    ]);
    await db.collection('transactions').insertMany([
      { user: a, tenantId: 'tenant-a', tokenType: 'credits', rawAmount: 10 },
      { user: b, tenantId: 'tenant-b', tokenType: 'credits', rawAmount: 20 },
    ]);
    const argv = process.argv;
    process.argv = ['node', 'delete-user.js', 'same@example.test', 'tenant-a'];
    const disconnect = jest.spyOn(mongoose, 'disconnect').mockResolvedValue(undefined);
    try {
      const exit = new Promise((resolve) => {
        complete = resolve;
      });
      require('../delete-user');
      expect(await exit).toBe(0);
      expect(await db.collection('users').countDocuments({ _id: a })).toBe(0);
      expect(await db.collection('users').countDocuments({ _id: b })).toBe(1);
      expect(await db.collection('balances').countDocuments({ user: a })).toBe(0);
      expect(await db.collection('balances').countDocuments({ user: b })).toBe(1);
      expect(await db.collection('transactions').countDocuments({ user: a })).toBe(0);
      expect(await db.collection('transactions').countDocuments({ user: b })).toBe(1);
    } finally {
      process.argv = argv;
      disconnect.mockRestore();
    }
  }, 60000);
});
