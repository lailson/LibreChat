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

describe('update-banner tenant selection', () => {
  let server;
  let main;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ main } = require('../update-banner'));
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
  const args = [
    'node',
    'update-banner',
    '2020-01-01T00:00:00Z',
    '2030-01-01T00:00:00Z',
    'Updated A',
    'true',
    'false',
  ];
  it('updates only the selected tenant banner', async () => {
    await expect(main(args, { LIBRECHAT_CLI_TENANT_ID: 'tenant-a' })).rejects.toThrow('exit:0');
    const rows = await mongoose.connection.db
      .collection('banners')
      .find({})
      .sort({ tenantId: 1 })
      .toArray();
    expect(rows.map(({ message }) => message)).toEqual(['Updated A', 'Banner B']);
  });
  it('creates a banner in A when only B has one', async () => {
    await mongoose.connection.db.collection('banners').deleteOne({ tenantId: 'tenant-a' });
    await expect(main(args, { LIBRECHAT_CLI_TENANT_ID: 'tenant-a' })).rejects.toThrow('exit:0');
    const rows = await mongoose.connection.db
      .collection('banners')
      .find({})
      .sort({ tenantId: 1 })
      .toArray();
    expect(rows.map(({ tenantId, message }) => [tenantId, message])).toEqual([
      ['tenant-a', 'Updated A'],
      ['tenant-b', 'Banner B'],
    ]);
  });
  it.each([undefined, '', '__SYSTEM__'])(
    'rejects unsafe tenant %p without writing',
    async (tenant) => {
      await expect(main(args, { LIBRECHAT_CLI_TENANT_ID: tenant })).rejects.toThrow(
        'A valid tenant ID is required',
      );
      expect(
        await mongoose.connection.db.collection('banners').countDocuments({ message: 'Updated A' }),
      ).toBe(0);
    },
  );
});
