const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
let complete;
const mockCache = {
  get: jest.fn(async () => ['fake-cache-key']),
  delete: jest.fn(async () => true),
};

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('~/cache/getLogStores', () => () => mockCache);
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => complete(code),
}));

describe('bulk deletion tenant selection', () => {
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
  it('deletes only the user and balance in the selected tenant', async () => {
    const db = mongoose.connection.db;
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    await db.collection('users').insertMany([
      { _id: b, email: 'same@example.test', tenantId: 'tenant-b' },
      { _id: a, email: 'same@example.test', tenantId: 'tenant-a' },
    ]);
    const offerId = new mongoose.Types.ObjectId();
    await db.collection('shareoffers').insertOne({
      _id: offerId,
      resourceType: 'agent',
      resourceId: new mongoose.Types.ObjectId(),
      senderId: b,
      recipientId: a,
      requestedRoleId: new mongoose.Types.ObjectId(),
      status: 'accepted',
      grantedPermBits: 1,
      version: 1,
      tenantId: 'tenant-a',
    });
    await db.collection('sharegrants').insertOne({
      offerId,
      resourceType: 'agent',
      resourceId: new mongoose.Types.ObjectId(),
      senderId: b,
      recipientId: a,
      permBits: 1,
      tenantId: 'tenant-a',
    });
    await db.collection('balances').insertMany([
      { user: b, tenantId: 'tenant-b', tokenCredits: 20 },
      { user: a, tenantId: 'tenant-a', tokenCredits: 10 },
    ]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-delete-users-'));
    const input = path.join(dir, 'users.json');
    fs.writeFileSync(input, JSON.stringify(['same@example.test']));
    const originalArgs = process.argv;
    const originalCacheMode = process.env.AUTH_USER_CACHE_MODE;
    process.env.AUTH_USER_CACHE_MODE = 'on';
    process.argv = ['node', 'delete-users.js', input, 'tenant-a', '--yes'];
    const disconnect = jest.spyOn(mongoose, 'disconnect').mockResolvedValue(undefined);
    try {
      const exit = new Promise((resolve) => {
        complete = resolve;
      });
      require('../delete-users');
      expect(await exit).toBe(0);
      expect(await db.collection('users').findOne({ _id: a })).toBeNull();
      expect((await db.collection('shareoffers').findOne({ _id: offerId })).status).toBe('revoked');
      expect((await db.collection('sharegrants').findOne({ offerId })).revokedAt).toBeInstanceOf(
        Date,
      );
      expect(await db.collection('users').findOne({ _id: b })).not.toBeNull();
      expect(await db.collection('balances').findOne({ user: a })).toBeNull();
      expect((await db.collection('balances').findOne({ user: b })).tokenCredits).toBe(20);
      expect(mockCache.get).toHaveBeenCalledWith(`auth-user-doc-byid:${a}`);
      expect(mockCache.get).not.toHaveBeenCalledWith(`auth-user-doc-byid:${b}`);
      expect(mockCache.delete).toHaveBeenCalledWith('fake-cache-key');
    } finally {
      process.argv = originalArgs;
      if (originalCacheMode === undefined) delete process.env.AUTH_USER_CACHE_MODE;
      else process.env.AUTH_USER_CACHE_MODE = originalCacheMode;
      disconnect.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});
