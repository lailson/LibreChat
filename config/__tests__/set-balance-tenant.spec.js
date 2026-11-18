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

describe('set-balance tenant selection', () => {
  let server;
  let main;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ main } = require('../set-balance'));
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => {
    await mongoose.connection.db.collection('users').deleteMany({});
    await mongoose.connection.db.collection('balances').deleteMany({});
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    await mongoose.connection.db.collection('users').insertMany([
      { _id: b, email: 'same@example.test', tenantId: 'tenant-b' },
      { _id: a, email: 'same@example.test', tenantId: 'tenant-a' },
    ]);
    await mongoose.connection.db.collection('balances').insertMany([
      { user: b, tenantId: 'tenant-b', tokenCredits: 20 },
      { user: a, tenantId: 'tenant-a', tokenCredits: 10 },
    ]);
  });
  it('updates only the selected tenant, even when another tenant has the same email', async () => {
    await expect(
      main(['node', 'set-balance', 'same@example.test', '99', 'tenant-a']),
    ).rejects.toThrow('exit:0');
    const balances = await mongoose.connection.db
      .collection('balances')
      .find({})
      .sort({ tenantId: 1 })
      .toArray();
    expect(balances.map(({ tenantId, tokenCredits }) => ({ tenantId, tokenCredits }))).toEqual([
      { tenantId: 'tenant-a', tokenCredits: 99 },
      { tenantId: 'tenant-b', tokenCredits: 20 },
    ]);
  });
  it.each([undefined, '', '__SYSTEM__'])('rejects an unsafe tenant %p', async (tenant) => {
    await expect(
      main(['node', 'set-balance', 'same@example.test', '99', tenant]),
    ).rejects.toThrow();
    const balances = await mongoose.connection.db
      .collection('balances')
      .find({})
      .sort({ tenantId: 1 })
      .toArray();
    expect(balances.map(({ tokenCredits }) => tokenCredits)).toEqual([10, 20]);
  });
});
