const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
let complete;

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => complete(code),
}));

describe('active-users tenant selection', () => {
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
  it('reports only active sessions from the selected tenant', async () => {
    const db = mongoose.connection.db;
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    await db.collection('users').insertMany([
      { _id: a, email: 'a@example.test', tenantId: 'tenant-a', name: 'A' },
      { _id: b, email: 'b@example.test', tenantId: 'tenant-b', name: 'B' },
    ]);
    await db.collection('sessions').insertMany([
      {
        user: a,
        tenantId: 'tenant-a',
        expiration: new Date('2030-01-01'),
        refreshTokenHash: 'fake-a',
      },
      {
        user: b,
        tenantId: 'tenant-b',
        expiration: new Date('2030-01-01'),
        refreshTokenHash: 'fake-b',
      },
    ]);
    const originalArgs = process.argv;
    process.argv = ['node', 'active-users.js', 'tenant-a'];
    const table = jest.spyOn(console, 'table').mockImplementation(() => {});
    try {
      const exit = new Promise((resolve) => {
        complete = resolve;
      });
      require('../active-users');
      expect(await exit).toBe(0);
      const rows = table.mock.calls[0][0];
      expect(rows.map((row) => row.Email)).toEqual(['a@example.test']);
    } finally {
      process.argv = originalArgs;
      table.mockRestore();
    }
  }, 60000);
});
