const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
let complete;

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => complete(code),
}));

describe('pricing corrections report tenant selection', () => {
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
  it('reports only correction transactions of the selected tenant', async () => {
    const db = mongoose.connection.db;
    await db.collection('transactions').insertMany([
      {
        user: new mongoose.Types.ObjectId(),
        tenantId: 'tenant-a',
        tokenType: 'credits',
        context: 'pricing-correction-fake-2026-10-30',
        rawAmount: 100,
        createdAt: new Date(),
      },
      {
        user: new mongoose.Types.ObjectId(),
        tenantId: 'tenant-b',
        tokenType: 'credits',
        context: 'pricing-correction-fake-2026-10-30',
        rawAmount: 900,
        createdAt: new Date(),
      },
    ]);
    const originalArgs = process.argv;
    process.argv = ['node', 'check-pricing-corrections.js', 'tenant-a'];
    const output = [];
    const logSpy = jest
      .spyOn(console, 'log')
      .mockImplementation((...parts) => output.push(parts.join(' ')));
    try {
      const exit = new Promise((resolve) => {
        complete = resolve;
      });
      require('../check-pricing-corrections');
      expect(await exit).toBe(0);
      expect(output.join('\n')).toContain('Found 1 pricing-correction refund transaction');
      expect(output.join('\n')).toContain('Total refunded: 100 credits');
    } finally {
      process.argv = originalArgs;
      logSpy.mockRestore();
    }
  }, 60000);
});
