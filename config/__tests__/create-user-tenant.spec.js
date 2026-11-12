const mongoose = require('mongoose');
const { PassThrough } = require('stream');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels, tenantStorage } = require('@librechat/data-schemas');

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => {
    throw new Error(`exit:${code}`);
  },
}));
jest.mock('~/server/services/AuthService', () => ({
  registerUser: async (user, additionalData) => {
    const mongoose = require('mongoose');
    const { tenantStorage } = require('@librechat/data-schemas');
    await mongoose.connection.db.collection('users').insertOne({
      email: user.email,
      username: user.username,
      tenantId: tenantStorage.getStore()?.tenantId,
      emailVerified: additionalData.emailVerified,
    });
    return { status: 200 };
  },
}));

describe('create-user tenant selection', () => {
  let server;
  let main;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ main } = require('../create-user'));
  }, 60000);
  afterAll(async () => {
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
  const input = () => {
    const stream = new PassThrough();
    stream.end('fake-password\n');
    return stream;
  };
  const args = [
    'node',
    'create-user',
    'same@example.test',
    'Same',
    'same',
    '--email-verified=true',
  ];
  it('creates A even when the same email and username belong to B', async () => {
    await expect(main(args, input(), { LIBRECHAT_CLI_TENANT_ID: 'tenant-a' })).rejects.toThrow(
      'exit:0',
    );
    const users = await mongoose.connection.db
      .collection('users')
      .find({})
      .sort({ tenantId: 1 })
      .toArray();
    expect(users.map(({ tenantId }) => tenantId)).toEqual(['tenant-a', 'tenant-b']);
    expect(tenantStorage.getStore()).toBeUndefined();
  });
  it.each([undefined, '', '__SYSTEM__'])(
    'rejects unsafe tenant %p without writing',
    async (tenant) => {
      await expect(main(args, input(), { LIBRECHAT_CLI_TENANT_ID: tenant })).rejects.toThrow(
        'A valid tenant ID is required',
      );
      expect(await mongoose.connection.db.collection('users').countDocuments()).toBe(1);
    },
  );
});
