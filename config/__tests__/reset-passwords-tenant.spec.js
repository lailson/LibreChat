const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
const mockCache = {
  get: jest.fn(async () => ['fake-cache-key']),
  delete: jest.fn(async () => true),
};
let complete;

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('~/cache/getLogStores', () => () => mockCache);
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  askQuestion: async () => 'ALL',
  silentExit: (code) => complete(code),
}));

describe('bulk password reset tenant selection', () => {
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
  it('resets and invalidates only the selected tenant even with --all', async () => {
    const db = mongoose.connection.db;
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    await db.collection('users').insertMany([
      { _id: b, email: 'b@example.test', tenantId: 'tenant-b', password: 'fake-old-hash' },
      { _id: a, email: 'a@example.test', tenantId: 'tenant-a', password: 'fake-old-hash' },
    ]);
    const originalArgs = process.argv;
    const originalTenant = process.env.LIBRECHAT_CLI_TENANT_ID;
    process.env.LIBRECHAT_CLI_TENANT_ID = 'tenant-a';
    process.argv = [
      'node',
      'reset-passwords.js',
      '--all',
      '--yes',
      '--new-password=fake-password-value',
    ];
    const disconnect = jest.spyOn(mongoose, 'disconnect').mockResolvedValue(undefined);
    try {
      const exit = new Promise((resolve) => {
        complete = resolve;
      });
      require('../reset-passwords');
      expect(await exit).toBe(0);
      const userA = await db.collection('users').findOne({ _id: a });
      const userB = await db.collection('users').findOne({ _id: b });
      expect(await bcrypt.compare('fake-password-value', userA.password)).toBe(true);
      expect(userB.password).toBe('fake-old-hash');
      expect(mockCache.get).toHaveBeenCalledWith(`auth-user-doc-byid:${a}`);
      expect(mockCache.get).not.toHaveBeenCalledWith(`auth-user-doc-byid:${b}`);
      expect(mockCache.delete).toHaveBeenCalledWith('fake-cache-key');
    } finally {
      process.argv = originalArgs;
      if (originalTenant === undefined) delete process.env.LIBRECHAT_CLI_TENANT_ID;
      else process.env.LIBRECHAT_CLI_TENANT_ID = originalTenant;
      disconnect.mockRestore();
    }
  }, 60000);
});
