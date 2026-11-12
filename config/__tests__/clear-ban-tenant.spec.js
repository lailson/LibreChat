const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
const mockLogDelete = jest.fn(async () => {});
const mockCacheDelete = jest.fn(async () => {});

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => {
    throw new Error(`exit:${code}`);
  },
}));
jest.mock('keyv', () => ({
  Keyv: jest.fn().mockImplementation(() => ({
    get: async () => true,
    delete: (...args) => mockCacheDelete(...args),
  })),
}));
jest.mock('~/cache', () => ({
  getLogStores: () => ({ get: async () => true, delete: (...args) => mockLogDelete(...args) }),
}));

describe('clear-ban tenant selection', () => {
  let server;
  let main;
  let idA;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ main } = require('../clear-ban'));
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => {
    await mongoose.connection.db.collection('users').deleteMany({});
    idA = new mongoose.Types.ObjectId();
    await mongoose.connection.db.collection('users').insertMany([
      { _id: new mongoose.Types.ObjectId(), tenantId: 'tenant-b', email: 'same@example.test' },
      { _id: idA, tenantId: 'tenant-a', email: 'same@example.test' },
    ]);
    jest.spyOn(mongoose, 'disconnect').mockResolvedValue();
  });
  afterEach(() => jest.restoreAllMocks());
  it('clears the user in A even if B has the same email', async () => {
    await expect(
      main(['node', 'clear-ban', '--email=same@example.test'], {
        LIBRECHAT_CLI_TENANT_ID: 'tenant-a',
      }),
    ).rejects.toThrow('exit:0');
    expect(mockLogDelete).toHaveBeenCalledTimes(1);
    expect(mockLogDelete).toHaveBeenCalledWith(String(idA));
    expect(mockCacheDelete).toHaveBeenCalledTimes(1);
  });
  it.each(['--all', '--list', '--ip=192.0.2.1'])(
    'rejects global action %s before deleting',
    async (flag) => {
      await expect(
        main(['node', 'clear-ban', flag, '--yes'], { LIBRECHAT_CLI_TENANT_ID: 'tenant-a' }),
      ).rejects.toThrow('Global and IP ban administration is unavailable');
      expect(mockLogDelete).not.toHaveBeenCalled();
      expect(mockCacheDelete).not.toHaveBeenCalled();
    },
  );
  it.each([undefined, '', '__SYSTEM__'])(
    'rejects unsafe tenant %p before deleting',
    async (tenant) => {
      await expect(
        main(['node', 'clear-ban', '--email=same@example.test'], {
          LIBRECHAT_CLI_TENANT_ID: tenant,
        }),
      ).rejects.toThrow('A valid tenant ID is required');
      expect(mockLogDelete).not.toHaveBeenCalled();
    },
  );
});
