const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => {
    throw new Error(`exit:${code}`);
  },
}));
jest.mock('~/server/services/AuthService', () => ({
  registerUser: async (user) => {
    const mongoose = require('mongoose');
    const { tenantStorage } = require('@librechat/data-schemas');
    await mongoose.connection.db.collection('users').insertOne({
      email: user.email,
      username: user.username,
      tenantId: tenantStorage.getStore()?.tenantId,
    });
    return { status: 200 };
  },
}));

describe('create-users tenant selection', () => {
  let server;
  let main;
  let directory;
  let filename;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ main } = require('../create-users'));
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-create-users-'));
    filename = path.join(directory, 'users.json');
    fs.writeFileSync(
      filename,
      JSON.stringify([{ email: 'same@example.test', username: 'same', password: 'fake-password' }]),
    );
  }, 60000);
  afterAll(async () => {
    fs.rmSync(directory, { recursive: true, force: true });
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => {
    await mongoose.connection.db.collection('users').deleteMany({});
    await mongoose.connection.db.collection('users').insertOne({
      email: 'same@example.test',
      username: 'same',
      tenantId: 'tenant-b',
    });
  });
  it('creates A even when the same email and username belong to B', async () => {
    await expect(
      main(['node', 'create-users', filename], { LIBRECHAT_CLI_TENANT_ID: 'tenant-a' }),
    ).rejects.toThrow('exit:0');
    const users = await mongoose.connection.db
      .collection('users')
      .find({})
      .sort({ tenantId: 1 })
      .toArray();
    expect(users.map(({ tenantId }) => tenantId)).toEqual(['tenant-a', 'tenant-b']);
  });
  it.each([undefined, '', '__SYSTEM__'])(
    'rejects unsafe tenant %p without writing',
    async (tenant) => {
      await expect(
        main(['node', 'create-users', filename], { LIBRECHAT_CLI_TENANT_ID: tenant }),
      ).rejects.toThrow('A valid tenant ID is required');
      expect(await mongoose.connection.db.collection('users').countDocuments()).toBe(1);
    },
  );
});
