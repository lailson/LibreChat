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

describe('delete-files-by-context tenant selection', () => {
  let server;
  let main;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ main } = require('../delete-files-by-context'));
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => {
    await mongoose.connection.db.collection('files').deleteMany({});
    await mongoose.connection.db.collection('files').insertMany([
      { tenantId: 'tenant-a', file_id: 'same', filename: 'a.txt', context: 'agents' },
      { tenantId: 'tenant-b', file_id: 'same', filename: 'b.txt', context: 'agents' },
    ]);
  });
  it('deletes only files in the selected tenant', async () => {
    await expect(
      main(['node', 'delete-files', 'agents'], { LIBRECHAT_CLI_TENANT_ID: 'tenant-a' }),
    ).rejects.toThrow('exit:0');
    const files = await mongoose.connection.db.collection('files').find({}).toArray();
    expect(files.map(({ tenantId }) => tenantId)).toEqual(['tenant-b']);
  });
  it('rejects physical deletion before deleting any database records', async () => {
    await expect(
      main(['node', 'delete-files', 'agents', '--delete-physical'], {
        LIBRECHAT_CLI_TENANT_ID: 'tenant-a',
      }),
    ).rejects.toThrow('Physical deletion is unavailable');
    expect(await mongoose.connection.db.collection('files').countDocuments()).toBe(2);
  });
  it.each([undefined, '', '__SYSTEM__'])(
    'rejects unsafe tenant %p without deleting',
    async (tenant) => {
      await expect(
        main(['node', 'delete-files', 'agents'], { LIBRECHAT_CLI_TENANT_ID: tenant }),
      ).rejects.toThrow('A valid tenant ID is required');
      expect(await mongoose.connection.db.collection('files').countDocuments()).toBe(2);
    },
  );
});
