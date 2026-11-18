const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  askQuestion: jest.fn(async () => 'yes'),
  silentExit: (code) => {
    throw new Error(`exit:${code}`);
  },
}));

describe('delete-old-files tenant selection', () => {
  let server;
  let main;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ main } = require('../delete-old-files'));
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => {
    await mongoose.connection.db.collection('files').deleteMany({});
    await mongoose.connection.db.collection('files').insertMany([
      {
        tenantId: 'tenant-a',
        file_id: 'same',
        filename: 'a.txt',
        createdAt: new Date('2020-01-01T00:00:00Z'),
      },
      {
        tenantId: 'tenant-b',
        file_id: 'same',
        filename: 'b.txt',
        createdAt: new Date('2020-01-01T00:00:00Z'),
      },
    ]);
  });
  it('deletes only files in the selected tenant', async () => {
    await expect(
      main(['node', 'delete-files', '30'], { LIBRECHAT_CLI_TENANT_ID: 'tenant-a' }),
    ).rejects.toThrow('exit:0');
    const files = await mongoose.connection.db.collection('files').find({}).toArray();
    expect(files.map(({ tenantId }) => tenantId)).toEqual(['tenant-b']);
  });
  it('rejects physical deletion before deleting any database records', async () => {
    await expect(
      main(['node', 'delete-files', '30', '--delete-physical'], {
        LIBRECHAT_CLI_TENANT_ID: 'tenant-a',
      }),
    ).rejects.toThrow('Physical deletion is unavailable');
    expect(await mongoose.connection.db.collection('files').countDocuments()).toBe(2);
  });
  it.each([undefined, '', '__SYSTEM__'])(
    'rejects unsafe tenant %p without deleting',
    async (tenant) => {
      await expect(
        main(['node', 'delete-files', '30'], { LIBRECHAT_CLI_TENANT_ID: tenant }),
      ).rejects.toThrow('A valid tenant ID is required');
      expect(await mongoose.connection.db.collection('files').countDocuments()).toBe(2);
    },
  );
});
