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

describe('delete-banner tenant selection', () => {
  let server;
  let main;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ main } = require('../delete-banner'));
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => {
    await mongoose.connection.db.collection('banners').deleteMany({});
    await mongoose.connection.db.collection('banners').insertMany([
      {
        tenantId: 'tenant-b',
        bannerId: 'b',
        message: 'Banner B',
        displayFrom: new Date('2020-01-01'),
      },
      {
        tenantId: 'tenant-a',
        bannerId: 'a',
        message: 'Banner A',
        displayFrom: new Date('2020-01-01'),
      },
    ]);
  });
  it('deletes only the selected tenant banner', async () => {
    await expect(main({ LIBRECHAT_CLI_TENANT_ID: 'tenant-a' })).rejects.toThrow('exit:0');
    const rows = await mongoose.connection.db.collection('banners').find({}).toArray();
    expect(rows.map(({ tenantId, message }) => [tenantId, message])).toEqual([
      ['tenant-b', 'Banner B'],
    ]);
  });
  it.each([undefined, '', '__SYSTEM__'])(
    'rejects unsafe tenant %p without deleting',
    async (tenant) => {
      await expect(main({ LIBRECHAT_CLI_TENANT_ID: tenant })).rejects.toThrow(
        'A valid tenant ID is required',
      );
      expect(await mongoose.connection.db.collection('banners').countDocuments()).toBe(2);
    },
  );
});
