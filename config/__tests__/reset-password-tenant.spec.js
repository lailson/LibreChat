const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
const mockCache = {
  get: jest.fn(async () => ['fake-cache-key']),
  delete: jest.fn(async () => true),
};

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('~/cache/getLogStores', () => () => mockCache);
jest.mock('readline', () => ({
  createInterface: () => ({
    question: (_prompt, callback) => callback('same@example.test'),
    close: () => {},
  }),
}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  askSilentQuestion: async () => 'fake-password-value',
}));

describe('reset-password tenant selection', () => {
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
  it('resets and invalidates only the selected tenant user', async () => {
    const db = mongoose.connection.db;
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    await db.collection('users').insertMany([
      { _id: b, email: 'same@example.test', tenantId: 'tenant-b', password: 'fake-old-hash' },
      { _id: a, email: 'same@example.test', tenantId: 'tenant-a', password: 'fake-old-hash' },
    ]);
    const originalArgs = process.argv;
    process.argv = ['node', 'reset-password.js', 'tenant-a'];
    let finish;
    const exit = new Promise((resolve) => {
      finish = resolve;
    });
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation((code) => finish(code));
    try {
      require('../reset-password');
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
      exitSpy.mockRestore();
    }
  }, 60000);
});
