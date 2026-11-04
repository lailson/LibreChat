const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
let complete;

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => complete(code),
}));

describe('list-balances tenant selection', () => {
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
  it('prints only users and balances from the selected tenant', async () => {
    const db = mongoose.connection.db;
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    await db.collection('users').insertMany([
      { _id: a, email: 'a@example.test', tenantId: 'tenant-a', name: 'A' },
      { _id: b, email: 'b@example.test', tenantId: 'tenant-b', name: 'B' },
    ]);
    await db.collection('balances').insertMany([
      { user: a, tenantId: 'tenant-a', tokenCredits: 10 },
      { user: b, tenantId: 'tenant-b', tokenCredits: 20 },
    ]);
    const originalArgs = process.argv;
    process.argv = ['node', 'list-balances.js', 'tenant-a'];
    const output = [];
    const logSpy = jest
      .spyOn(console, 'log')
      .mockImplementation((...parts) => output.push(parts.join(' ')));
    try {
      const exit = new Promise((resolve) => {
        complete = resolve;
      });
      require('../list-balances');
      expect(await exit).toBe(0);
      expect(output.join('\n')).toContain('a@example.test');
      expect(output.join('\n')).not.toContain('b@example.test');
    } finally {
      process.argv = originalArgs;
      logSpy.mockRestore();
    }
  }, 60000);
});
