const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
let complete;

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => complete(code),
}));

describe('pricing correction context migration tenant selection', () => {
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
  it('retags only transactions in the selected tenant', async () => {
    const db = mongoose.connection.db;
    await db.collection('transactions').insertMany([
      {
        user: new mongoose.Types.ObjectId(),
        tenantId: 'tenant-a',
        tokenType: 'credits',
        context: 'pricing-correction-2026-10-30',
        createdAt: new Date(),
      },
      {
        user: new mongoose.Types.ObjectId(),
        tenantId: 'tenant-b',
        tokenType: 'credits',
        context: 'pricing-correction-2026-10-30',
        createdAt: new Date(),
      },
    ]);
    const originalArgs = process.argv;
    const originalTenant = process.env.LIBRECHAT_CLI_TENANT_ID;
    process.env.LIBRECHAT_CLI_TENANT_ID = 'tenant-a';
    process.argv = ['node', 'migrate-pricing-correction-context.js', '--model=fake-model'];
    try {
      const exit = new Promise((resolve) => {
        complete = resolve;
      });
      require('../migrate-pricing-correction-context');
      expect(await exit).toBe(0);
      const a = await db.collection('transactions').findOne({ tenantId: 'tenant-a' });
      const b = await db.collection('transactions').findOne({ tenantId: 'tenant-b' });
      expect(a.context).toBe('pricing-correction-fake-model-2026-10-30');
      expect(b.context).toBe('pricing-correction-2026-10-30');
    } finally {
      process.argv = originalArgs;
      if (originalTenant === undefined) delete process.env.LIBRECHAT_CLI_TENANT_ID;
      else process.env.LIBRECHAT_CLI_TENANT_ID = originalTenant;
    }
  }, 60000);
});
