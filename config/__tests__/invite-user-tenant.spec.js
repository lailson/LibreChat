const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  checkEmailConfig: () => true,
}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => {
    throw new Error(`exit:${code}`);
  },
}));
jest.mock('../../api/models', () => {
  const mongoose = require('mongoose');
  const { createMethods } = require('@librechat/data-schemas');
  return createMethods(mongoose);
});
jest.mock('../../api/server/utils', () => ({ sendEmail: jest.fn(async () => {}) }));

describe('invite-user tenant selection', () => {
  let server;
  let main;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ main } = require('../invite-user'));
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => {
    await mongoose.connection.db.collection('users').deleteMany({});
    await mongoose.connection.db.collection('tokens').deleteMany({});
    await mongoose.connection.db.collection('users').insertOne({
      _id: new mongoose.Types.ObjectId(),
      email: 'same@example.test',
      tenantId: 'tenant-b',
    });
    await mongoose.connection.db.collection('tokens').insertOne({
      userId: new mongoose.Types.ObjectId(),
      email: 'same@example.test',
      tenantId: 'tenant-b',
      token: 'fake-existing-hash',
      createdAt: new Date(),
      expiresAt: new Date('2030-01-01'),
    });
  });
  it('invites tenant A despite a user with the same email in tenant B', async () => {
    await expect(main(['node', 'invite-user', 'same@example.test', 'tenant-a'])).rejects.toThrow(
      'exit:0',
    );
    const tokens = await mongoose.connection.db
      .collection('tokens')
      .find({})
      .sort({ tenantId: 1 })
      .toArray();
    expect(tokens.map(({ tenantId }) => tenantId)).toEqual(['tenant-a', 'tenant-b']);
    expect(tokens[1].token).toBe('fake-existing-hash');
  });
  it.each([undefined, '', '__SYSTEM__'])(
    'rejects an unsafe tenant %p before writing',
    async (tenant) => {
      await expect(main(['node', 'invite-user', 'fresh@example.test', tenant])).rejects.toThrow();
      expect(await mongoose.connection.db.collection('tokens').countDocuments()).toBe(1);
    },
  );
});
