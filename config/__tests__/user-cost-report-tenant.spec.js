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

describe('individual cost report tenant selection', () => {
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
  it('selects the tenant user and its transactions and conversation titles', async () => {
    const db = mongoose.connection.db;
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    await db.collection('users').insertMany([
      { _id: b, email: 'same@example.test', tenantId: 'tenant-b', name: 'B' },
      { _id: a, email: 'same@example.test', tenantId: 'tenant-a', name: 'A' },
    ]);
    await db.collection('transactions').insertMany([
      {
        user: a,
        tenantId: 'tenant-a',
        tokenType: 'completion',
        model: 'fake-model',
        valueKey: 'correct-rate',
        rawAmount: -10,
        tokenValue: -10,
        conversationId: 'same-conversation',
        createdAt: new Date(),
      },
      {
        user: b,
        tenantId: 'tenant-b',
        tokenType: 'completion',
        model: 'fake-model',
        valueKey: 'correct-rate',
        rawAmount: -90,
        tokenValue: -90,
        conversationId: 'same-conversation',
        createdAt: new Date(),
      },
    ]);
    await db.collection('conversations').insertMany([
      {
        user: a.toString(),
        tenantId: 'tenant-a',
        conversationId: 'same-conversation',
        title: 'title-a',
      },
      {
        user: b.toString(),
        tenantId: 'tenant-b',
        conversationId: 'same-conversation',
        title: 'title-b',
      },
    ]);
    const originalArgs = process.argv;
    const originalTenant = process.env.LIBRECHAT_CLI_TENANT_ID;
    process.env.LIBRECHAT_CLI_TENANT_ID = 'tenant-a';
    process.argv = ['node', 'user-cost-report.js', 'same@example.test'];
    const output = [];
    const logSpy = jest
      .spyOn(console, 'log')
      .mockImplementation((...parts) => output.push(parts.join(' ')));
    const table = jest.spyOn(console, 'table').mockImplementation(() => {});
    try {
      const exit = new Promise((resolve) => {
        complete = resolve;
      });
      require('../user-cost-report');
      expect(await exit).toBe(0);
      expect(output.join('\n')).toContain('Cost Report — A <same@example.test>');
      expect(output.join('\n')).toContain('Credits   : 10');
      expect(JSON.stringify(table.mock.calls)).toContain('title-a');
      expect(JSON.stringify(table.mock.calls)).not.toContain('title-b');
    } finally {
      process.argv = originalArgs;
      if (originalTenant === undefined) delete process.env.LIBRECHAT_CLI_TENANT_ID;
      else process.env.LIBRECHAT_CLI_TENANT_ID = originalTenant;
      logSpy.mockRestore();
      table.mockRestore();
    }
  }, 60000);
});
