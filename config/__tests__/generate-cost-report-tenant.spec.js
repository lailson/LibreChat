const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
let complete;

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => complete(code),
}));

describe('cost report tenant selection', () => {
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
  it('aggregates spend, balance and user count only for the selected tenant', async () => {
    const db = mongoose.connection.db;
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    await db.collection('users').insertMany([
      { _id: a, email: 'a@example.test', tenantId: 'tenant-a' },
      { _id: b, email: 'b@example.test', tenantId: 'tenant-b' },
    ]);
    await db.collection('balances').insertMany([
      { user: a, tenantId: 'tenant-a', tokenCredits: 100 },
      { user: b, tenantId: 'tenant-b', tokenCredits: 900 },
    ]);
    await db.collection('transactions').insertMany([
      {
        user: a,
        tenantId: 'tenant-a',
        tokenType: 'completion',
        model: 'fake-model',
        tokenValue: -10,
        createdAt: new Date(),
      },
      {
        user: b,
        tenantId: 'tenant-b',
        tokenType: 'completion',
        model: 'fake-model',
        tokenValue: -90,
        createdAt: new Date(),
      },
    ]);
    const originalArgs = process.argv;
    process.argv = ['node', 'generate-cost-report.js', 'tenant-a'];
    const table = jest.spyOn(console, 'table').mockImplementation(() => {});
    try {
      const exit = new Promise((resolve) => {
        complete = resolve;
      });
      require('../generate-cost-report');
      expect(await exit).toBe(0);
      const summary = table.mock.calls[0][0];
      const value = (name) => summary.find((row) => row.Metric === name)?.Value;
      expect(value('Total spent (credits)')).toBe('10');
      expect(value('Current balance (credits)')).toBe('100');
      expect(value('Users with balance')).toBe('1 / 1');
    } finally {
      process.argv = originalArgs;
      table.mockRestore();
    }
  }, 60000);
});
