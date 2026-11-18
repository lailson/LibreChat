const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');

jest.mock('../connect', () => jest.fn(async () => {}));

describe('list-users tenant selection', () => {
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
  it('prints only users from the selected tenant', async () => {
    const db = mongoose.connection.db;
    await db.collection('users').insertMany([
      {
        _id: new mongoose.Types.ObjectId(),
        email: 'a@example.test',
        tenantId: 'tenant-a',
        name: 'A',
      },
      {
        _id: new mongoose.Types.ObjectId(),
        email: 'b@example.test',
        tenantId: 'tenant-b',
        name: 'B',
      },
    ]);
    const originalArgs = process.argv;
    process.argv = ['node', 'list-users.js', 'tenant-a'];
    const output = [];
    const logSpy = jest
      .spyOn(console, 'log')
      .mockImplementation((...parts) => output.push(parts.join(' ')));
    let finish;
    const exit = new Promise((resolve) => {
      finish = resolve;
    });
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation((code) => finish(code));
    try {
      require('../list-users');
      expect(await exit).toBe(0);
      expect(output.join('\n')).toContain('a@example.test');
      expect(output.join('\n')).not.toContain('b@example.test');
      expect(output.join('\n')).toContain('Total Users: 1');
    } finally {
      process.argv = originalArgs;
      logSpy.mockRestore();
      exitSpy.mockRestore();
    }
  }, 60000);
});
