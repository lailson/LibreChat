const fs = require('fs').promises;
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

describe('cleanup-orphan-files tenant selection', () => {
  let server;
  let main;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ main } = require('../cleanup-orphan-files'));
  }, 60000);
  afterAll(async () => {
    jest.restoreAllMocks();
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => {
    await mongoose.connection.db.collection('files').deleteMany({});
    await mongoose.connection.db.collection('files').insertMany([
      {
        tenantId: 'tenant-a',
        file_id: 'a',
        filename: 'a.txt',
        filepath: '/uploads/missing-a.txt',
        createdAt: new Date('2020-01-01T00:00:00Z'),
      },
      {
        tenantId: 'tenant-b',
        file_id: 'b',
        filename: 'b.txt',
        filepath: '/uploads/missing-b.txt',
        createdAt: new Date('2020-01-01T00:00:00Z'),
      },
    ]);
    jest.spyOn(fs, 'access').mockRejectedValue(new Error('missing test file'));
  });
  afterEach(() => jest.restoreAllMocks());
  it('deletes orphan records only for the selected tenant', async () => {
    await expect(
      main(['node', 'cleanup', '--side=records', '--apply', '--yes'], {
        LIBRECHAT_CLI_TENANT_ID: 'tenant-a',
      }),
    ).rejects.toThrow('exit:0');
    const files = await mongoose.connection.db.collection('files').find({}).toArray();
    expect(files.map(({ tenantId }) => tenantId)).toEqual(['tenant-b']);
  });
  it.each(['both', 'blobs'])(
    'rejects unsafe blob scope %s without deleting records',
    async (side) => {
      await expect(
        main(['node', 'cleanup', `--side=${side}`, '--apply', '--yes'], {
          LIBRECHAT_CLI_TENANT_ID: 'tenant-a',
        }),
      ).rejects.toThrow('Blob cleanup is unavailable');
      expect(await mongoose.connection.db.collection('files').countDocuments()).toBe(2);
    },
  );
  it.each([undefined, '', '__SYSTEM__'])(
    'rejects unsafe tenant %p without deleting',
    async (tenant) => {
      await expect(
        main(['node', 'cleanup', '--side=records', '--apply', '--yes'], {
          LIBRECHAT_CLI_TENANT_ID: tenant,
        }),
      ).rejects.toThrow('A valid tenant ID is required');
      expect(await mongoose.connection.db.collection('files').countDocuments()).toBe(2);
    },
  );
});
