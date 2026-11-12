const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
const prompts = [];
let complete;

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('~/cache/getLogStores', () => jest.fn());
jest.mock('~/server/services/Config', () => ({ getAppConfig: jest.fn(async () => ({})) }));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  askQuestion: async (prompt) => {
    prompts.push(prompt);
    return 'n';
  },
  silentExit: (code) => complete(code),
}));

describe('delete-user tenant selection', () => {
  let server;
  let originalArgs;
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
  it('asks to delete the selected tenant user when another tenant has the same email', async () => {
    const db = mongoose.connection.db;
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    await db.collection('users').insertMany([
      { _id: b, email: 'same@example.test', tenantId: 'tenant-b' },
      { _id: a, email: 'same@example.test', tenantId: 'tenant-a' },
    ]);
    originalArgs = process.argv;
    process.argv = ['node', 'delete-user.js', 'same@example.test', 'tenant-a'];
    const disconnect = jest.spyOn(mongoose, 'disconnect').mockResolvedValue(undefined);
    try {
      const exit = new Promise((resolve) => {
        complete = resolve;
      });
      require('../delete-user');
      expect(await exit).toBe(0);
      expect(prompts[0]).toContain(a.toString());
      expect(prompts[0]).toContain('tenant-a');
      expect(prompts[0]).not.toContain(b.toString());
      expect(await db.collection('users').countDocuments()).toBe(2);
    } finally {
      process.argv = originalArgs;
      disconnect.mockRestore();
    }
  }, 60000);
});
