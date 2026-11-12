const mongoose = require('mongoose');
const { PassThrough } = require('stream');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('~/cache/getLogStores', () => jest.fn());
jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn(async () => ({ balance: { enabled: true, startBalance: 100 } })),
}));
jest.mock('~/server/utils', () => ({
  ...jest.requireActual('~/server/utils'),
  sendEmail: jest.fn(async () => {}),
}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => {
    throw new Error(`exit:${code}`);
  },
}));

describe('create-user execution across tenants', () => {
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
  it('creates A and its balance while preserving the same email in B', async () => {
    const db = mongoose.connection.db;
    const b = new mongoose.Types.ObjectId();
    await db
      .collection('users')
      .insertOne({ _id: b, tenantId: 'tenant-b', email: 'same@example.test', username: 'same' });
    await db.collection('balances').insertOne({ user: b, tenantId: 'tenant-b', tokenCredits: 200 });
    const { main } = require('../create-user');
    const input = new PassThrough();
    input.end('fake-password-123\n');
    const disconnect = jest.spyOn(mongoose, 'disconnect').mockResolvedValue(undefined);
    try {
      await expect(
        main(['node', 'create-user', 'same@example.test', 'Fake Name', 'same'], input, {
          LIBRECHAT_CLI_TENANT_ID: 'tenant-a',
        }),
      ).rejects.toThrow('exit:0');
      const a = await db
        .collection('users')
        .findOne({ tenantId: 'tenant-a', email: 'same@example.test' });
      expect(a).toBeTruthy();
      expect(await db.collection('users').countDocuments({ _id: b, tenantId: 'tenant-b' })).toBe(1);
      expect(
        (await db.collection('balances').findOne({ tenantId: 'tenant-a', user: a._id }))
          ?.tokenCredits,
      ).toBe(100);
      expect(
        (await db.collection('balances').findOne({ tenantId: 'tenant-b', user: b }))?.tokenCredits,
      ).toBe(200);
      expect(require('~/server/utils').sendEmail).not.toHaveBeenCalled();
    } finally {
      disconnect.mockRestore();
    }
  }, 60000);
});
