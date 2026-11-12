const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  askQuestion: jest.fn(async () => 'y'),
  silentExit: (code) => {
    throw new Error(`exit:${code}`);
  },
}));

describe('reset-terms tenant selection', () => {
  let server;
  let main;
  const acceptedAt = new Date('2025-01-01T00:00:00Z');
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ main } = require('../reset-terms'));
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => {
    await mongoose.connection.db.collection('users').deleteMany({});
    await mongoose.connection.db.collection('users').insertMany([
      { tenantId: 'tenant-a', termsAccepted: true, termsAcceptedAt: acceptedAt },
      { tenantId: 'tenant-b', termsAccepted: true, termsAcceptedAt: acceptedAt },
    ]);
  });
  it('resets only the selected tenant', async () => {
    await expect(main({ LIBRECHAT_CLI_TENANT_ID: 'tenant-a' })).rejects.toThrow('exit:0');
    const users = await mongoose.connection.db
      .collection('users')
      .find({})
      .sort({ tenantId: 1 })
      .toArray();
    expect(users[0]).toMatchObject({
      tenantId: 'tenant-a',
      termsAccepted: false,
      termsAcceptedAt: null,
    });
    expect(users[1]).toMatchObject({
      tenantId: 'tenant-b',
      termsAccepted: true,
      termsAcceptedAt: acceptedAt,
    });
  });
  it.each([undefined, '', '__SYSTEM__'])(
    'rejects unsafe tenant %p without writing',
    async (tenant) => {
      await expect(main({ LIBRECHAT_CLI_TENANT_ID: tenant })).rejects.toThrow(
        'A valid tenant ID is required',
      );
      expect(
        await mongoose.connection.db.collection('users').countDocuments({ termsAccepted: true }),
      ).toBe(2);
    },
  );
});
