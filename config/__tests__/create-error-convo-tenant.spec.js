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

describe('create-error-convo tenant selection', () => {
  let server;
  let main;
  let idA;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ main } = require('../create-error-convo'));
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => {
    for (const name of ['users', 'conversations', 'messages']) {
      await mongoose.connection.db.collection(name).deleteMany({});
    }
    idA = new mongoose.Types.ObjectId();
    await mongoose.connection.db.collection('users').insertMany([
      { _id: new mongoose.Types.ObjectId(), tenantId: 'tenant-b', email: 'same@example.test' },
      { _id: idA, tenantId: 'tenant-a', email: 'same@example.test' },
    ]);
  });
  const args = ['node', 'create-error-convo', 'same@example.test'];
  it('creates the gallery and every message for the selected tenant user', async () => {
    await expect(main(args, { LIBRECHAT_CLI_TENANT_ID: 'tenant-a' })).rejects.toThrow('exit:0');
    const conversations = await mongoose.connection.db
      .collection('conversations')
      .find({})
      .toArray();
    const messages = await mongoose.connection.db.collection('messages').find({}).toArray();
    expect(conversations).toHaveLength(1);
    expect(conversations[0]).toMatchObject({ tenantId: 'tenant-a', user: String(idA) });
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.every((row) => row.tenantId === 'tenant-a' && row.user === String(idA))).toBe(
      true,
    );
  });
  it.each([undefined, '', '__SYSTEM__'])(
    'rejects unsafe tenant %p without writing',
    async (tenant) => {
      await expect(main(args, { LIBRECHAT_CLI_TENANT_ID: tenant })).rejects.toThrow(
        'A valid tenant ID is required',
      );
      expect(await mongoose.connection.db.collection('conversations').countDocuments()).toBe(0);
      expect(await mongoose.connection.db.collection('messages').countDocuments()).toBe(0);
    },
  );
});
