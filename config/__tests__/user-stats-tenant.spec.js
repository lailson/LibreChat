const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
let complete;

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => complete(code),
}));

describe('user-stats tenant selection', () => {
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
  it('reports only selected tenant users and counts', async () => {
    const db = mongoose.connection.db;
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    await db.collection('users').insertMany([
      { _id: a, email: 'a@example.test', tenantId: 'tenant-a', name: 'A' },
      { _id: b, email: 'b@example.test', tenantId: 'tenant-b', name: 'B' },
    ]);
    await db.collection('conversations').insertMany([
      { user: a.toString(), tenantId: 'tenant-a' },
      { user: a.toString(), tenantId: 'tenant-b' },
      { user: b.toString(), tenantId: 'tenant-b' },
    ]);
    await db.collection('messages').insertMany([
      { user: a.toString(), tenantId: 'tenant-a' },
      { user: a.toString(), tenantId: 'tenant-b' },
    ]);
    const originalArgs = process.argv;
    process.argv = ['node', 'user-stats.js', 'tenant-a'];
    const table = jest.spyOn(console, 'table').mockImplementation(() => {});
    try {
      const exit = new Promise((resolve) => {
        complete = resolve;
      });
      require('../user-stats');
      expect(await exit).toBe(0);
      expect(table.mock.calls[0][0]).toEqual([
        { User: 'A', Email: 'a@example.test', Conversations: 1, Messages: 1 },
      ]);
    } finally {
      process.argv = originalArgs;
      table.mockRestore();
    }
  }, 60000);
});
