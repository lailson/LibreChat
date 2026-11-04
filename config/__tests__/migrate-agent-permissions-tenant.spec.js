const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
const mockTenantIds = [];
const mockGrantPermission = jest.fn(async () => {
  mockTenantIds.push(require('@librechat/data-schemas').tenantStorage.getStore()?.tenantId);
});

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  ensureRequiredCollectionsExist: jest.fn(async () => {}),
}));
jest.mock('~/db/models', () => {
  const mongoose = require('mongoose');
  return require('@librechat/data-schemas').createModels(mongoose);
});
jest.mock('~/models', () => ({
  findRoleByIdentifier: jest.fn(async () => ({ _id: new (require('mongoose').Types.ObjectId)() })),
}));
jest.mock('~/server/services/PermissionService', () => ({
  grantPermission: (...args) => mockGrantPermission(...args),
}));

describe('agent permissions migration tenant selection', () => {
  let server;
  let migrate;
  let idA;
  let idB;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ migrateAgentPermissionsEnhanced: migrate } = require('../migrate-agent-permissions'));
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => {
    mockTenantIds.length = 0;
    for (const name of ['agents', 'aclentries', 'projects']) {
      await mongoose.connection.db.collection(name).deleteMany({});
    }
    idA = new mongoose.Types.ObjectId();
    idB = new mongoose.Types.ObjectId();
    await mongoose.connection.db.collection('agents').insertMany([
      {
        _id: idA,
        tenantId: 'tenant-a',
        id: 'agent-a',
        name: 'A',
        author: new mongoose.Types.ObjectId(),
      },
      {
        _id: idB,
        tenantId: 'tenant-b',
        id: 'agent-b',
        name: 'B',
        author: new mongoose.Types.ObjectId(),
      },
    ]);
    await mongoose.connection.db
      .collection('projects')
      .insertOne({ name: 'instance', tenantId: 'tenant-b', agentIds: ['agent-a', 'agent-b'] });
  });
  it('migrates only A and ignores the global project of B', async () => {
    const result = await migrate({ tenantId: 'tenant-a', dryRun: false });
    expect(result).toMatchObject({ migrated: 1, ownerGrants: 1, publicViewGrants: 0, errors: 0 });
    expect(mockGrantPermission).toHaveBeenCalledTimes(1);
    expect(mockTenantIds).toEqual(['tenant-a']);
    expect(String(mockGrantPermission.mock.calls[0][0].resourceId)).toBe(String(idA));
  });
  it('refuses ambiguous legacy project grants before writing', async () => {
    await mongoose.connection.db
      .collection('projects')
      .insertOne({ name: 'instance', agentIds: ['agent-a'] });
    await expect(migrate({ tenantId: 'tenant-a', dryRun: false })).rejects.toThrow(
      'Legacy instance project requires tenant attribution',
    );
    expect(mockGrantPermission).not.toHaveBeenCalled();
  });
  it.each([undefined, '', '__SYSTEM__'])(
    'rejects unsafe tenant %p without grants',
    async (tenant) => {
      await expect(migrate({ tenantId: tenant, dryRun: false })).rejects.toThrow(
        'A valid tenant ID is required',
      );
      expect(mockGrantPermission).not.toHaveBeenCalled();
    },
  );
});
