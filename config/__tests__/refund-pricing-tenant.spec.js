const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
let complete;

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => complete(code),
}));
jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  getBalanceConfig: () => ({ enabled: true }),
}));
jest.mock('~/server/services/Config/app', () => ({ getAppConfig: jest.fn(async () => ({})) }));
jest.mock('~/models', () => {
  const mongoose = require('mongoose');
  const { createMethods } = require('@librechat/data-schemas');
  return {
    getValueKey: () => 'correct-rate',
    getMultiplier: () => 1,
    createTransaction: createMethods(mongoose).createTransaction,
  };
});

describe('pricing refund tenant selection', () => {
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
  it('refunds only the selected tenant and stamps its transaction', async () => {
    const db = mongoose.connection.db;
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    await db.collection('users').insertMany([
      { _id: a, email: 'a@example.test', tenantId: 'tenant-a' },
      { _id: b, email: 'b@example.test', tenantId: 'tenant-b' },
    ]);
    await db.collection('balances').insertMany([
      { user: a, tenantId: 'tenant-a', tokenCredits: 100 },
      { user: b, tenantId: 'tenant-b', tokenCredits: 100 },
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
        rawAmount: -100,
        tokenValue: -200,
        createdAt: new Date(),
      },
    ]);
    const originalArgs = process.argv;
    const originalTenant = process.env.LIBRECHAT_CLI_TENANT_ID;
    process.env.LIBRECHAT_CLI_TENANT_ID = 'tenant-a';
    process.argv = ['node', 'refund-pricing-errors.js', '--min=1'];
    try {
      const exit = new Promise((resolve) => {
        complete = resolve;
      });
      require('../refund-pricing-errors');
      expect(await exit).toBe(0);
      const balanceA = await db.collection('balances').findOne({ user: a });
      const balanceB = await db.collection('balances').findOne({ user: b });
      expect(balanceA.tokenCredits).toBeGreaterThan(100);
      expect(balanceB.tokenCredits).toBe(100);
      const refunds = await db.collection('transactions').find({ tokenType: 'credits' }).toArray();
      expect(refunds).toHaveLength(1);
      expect(refunds[0].tenantId).toBe('tenant-a');
      expect(require('~/server/services/Config/app').getAppConfig).toHaveBeenCalledWith({
        failClosed: true,
      });
      expect(refunds[0].user.toString()).toBe(a.toString());
    } finally {
      process.argv = originalArgs;
      if (originalTenant === undefined) delete process.env.LIBRECHAT_CLI_TENANT_ID;
      else process.env.LIBRECHAT_CLI_TENANT_ID = originalTenant;
    }
  }, 60000);
});
