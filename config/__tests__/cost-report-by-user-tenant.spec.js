const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
let complete;

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => complete(code),
}));
jest.mock('~/models', () => ({ getMultiplier: () => 1, getCacheMultiplier: () => 1 }));

describe('cost report by user tenant selection', () => {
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
  it('reports only selected tenant users and their transaction totals', async () => {
    const db = mongoose.connection.db;
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    await db.collection('users').insertMany([
      { _id: a, email: 'a@example.test', tenantId: 'tenant-a', name: 'A' },
      { _id: b, email: 'b@example.test', tenantId: 'tenant-b', name: 'B' },
    ]);
    await db.collection('transactions').insertMany([
      {
        user: a,
        tenantId: 'tenant-a',
        tokenType: 'completion',
        model: 'fake-model',
        rawAmount: -1000000,
        tokenValue: -1000000,
        createdAt: new Date(),
      },
      {
        user: b,
        tenantId: 'tenant-b',
        tokenType: 'completion',
        model: 'fake-model',
        rawAmount: -9000000,
        tokenValue: -9000000,
        createdAt: new Date(),
      },
    ]);
    const originalArgs = process.argv;
    process.argv = ['node', 'generate-cost-report-by-user.js', 'tenant-a'];
    const table = jest.spyOn(console, 'table').mockImplementation(() => {});
    try {
      const exit = new Promise((resolve) => {
        complete = resolve;
      });
      require('../generate-cost-report-by-user');
      expect(await exit).toBe(0);
      const rows = table.mock.calls[0][0];
      expect(rows.map((row) => row.Email)).toEqual(['a@example.test']);
      expect(rows[0]['Billed $']).toBe('1.0000');
    } finally {
      process.argv = originalArgs;
      table.mockRestore();
    }
  }, 60000);
});
