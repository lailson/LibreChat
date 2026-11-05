const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('~/server/services/Config', () => ({ getAppConfig: jest.fn(async () => ({})) }));
jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  getBalanceConfig: () => ({ enabled: true }),
}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => {
    throw new Error(`exit:${code}`);
  },
}));
jest.mock('~/models', () => {
  const mongoose = require('mongoose');
  const { createMethods } = require('@librechat/data-schemas');
  return createMethods(mongoose);
});

describe('add-balance tenant selection', () => {
  let server;
  let main;
  let a;
  let b;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ main } = require('../add-balance'));
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => {
    const db = mongoose.connection.db;
    await Promise.all(
      ['users', 'balances', 'transactions'].map((name) => db.collection(name).deleteMany({})),
    );
    a = new mongoose.Types.ObjectId();
    b = new mongoose.Types.ObjectId();
    await db.collection('users').insertMany([
      { _id: b, email: 'same@example.test', tenantId: 'tenant-b' },
      { _id: a, email: 'same@example.test', tenantId: 'tenant-a' },
    ]);
    await db.collection('balances').insertMany([
      { user: b, tenantId: 'tenant-b', tokenCredits: 20 },
      { user: a, tenantId: 'tenant-a', tokenCredits: 10 },
    ]);
  });
  it('credits only the selected tenant and creates its transaction', async () => {
    await expect(
      main(['node', 'add-balance', 'same@example.test', '99', 'tenant-a']),
    ).rejects.toThrow('exit:0');
    const db = mongoose.connection.db;
    const balances = await db.collection('balances').find({}).sort({ tenantId: 1 }).toArray();
    expect(balances[0].tokenCredits).toBeGreaterThan(10);
    expect(balances[1].tokenCredits).toBe(20);
    const transactions = await db.collection('transactions').find({}).toArray();
    expect(transactions).toHaveLength(1);
    expect(transactions[0].tenantId).toBe('tenant-a');
    expect(transactions[0].user.toString()).toBe(a.toString());
  });
  it.each([undefined, '', '__SYSTEM__'])(
    'rejects an unsafe tenant %p before writing',
    async (tenant) => {
      await expect(
        main(['node', 'add-balance', 'same@example.test', '99', tenant]),
      ).rejects.toThrow();
      const db = mongoose.connection.db;
      expect(await db.collection('transactions').countDocuments()).toBe(0);
      const balances = await db.collection('balances').find({}).sort({ tenantId: 1 }).toArray();
      expect(balances.map(({ tokenCredits }) => tokenCredits)).toEqual([10, 20]);
    },
  );
});
