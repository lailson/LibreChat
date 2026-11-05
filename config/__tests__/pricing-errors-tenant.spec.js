const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
let complete;

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => complete(code),
}));
jest.mock('~/models', () => ({ getValueKey: () => 'correct-rate', getMultiplier: () => 1 }));

describe('pricing errors report tenant selection', () => {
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
  it('reports only selected tenant transactions and users', async () => {
    const db = mongoose.connection.db;
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    await db.collection('users').insertMany([
      { _id: a, email: 'a@example.test', tenantId: 'tenant-a' },
      { _id: b, email: 'b@example.test', tenantId: 'tenant-b' },
    ]);
    await db.collection('transactions').insertMany([
      {
        user: a,
        tenantId: 'tenant-a',
        tokenType: 'completion',
        model: 'fake-model',
        valueKey: 'old-rate',
        rawAmount: -100,
        tokenValue: -200,
        createdAt: new Date(),
      },
      {
        user: b,
        tenantId: 'tenant-b',
        tokenType: 'completion',
        model: 'fake-model',
        valueKey: 'old-rate',
        rawAmount: -900,
        tokenValue: -1800,
        createdAt: new Date(),
      },
    ]);
    const originalArgs = process.argv;
    const originalTenant = process.env.LIBRECHAT_CLI_TENANT_ID;
    process.env.LIBRECHAT_CLI_TENANT_ID = 'tenant-a';
    process.argv = ['node', 'check-pricing-errors.js'];
    const output = [];
    const logSpy = jest
      .spyOn(console, 'log')
      .mockImplementation((...parts) => output.push(parts.join(' ')));
    try {
      const exit = new Promise((resolve) => {
        complete = resolve;
      });
      require('../check-pricing-errors');
      expect(await exit).toBe(0);
      expect(output.join('\n')).toContain('a@example.test');
      expect(output.join('\n')).not.toContain('b@example.test');
      expect(output.join('\n')).toContain('Total overcharge: 100 credits');
    } finally {
      process.argv = originalArgs;
      if (originalTenant === undefined) delete process.env.LIBRECHAT_CLI_TENANT_ID;
      else process.env.LIBRECHAT_CLI_TENANT_ID = originalTenant;
      logSpy.mockRestore();
    }
  }, 60000);
});
