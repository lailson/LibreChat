jest.mock('../connect', () => jest.fn().mockResolvedValue(true));
jest.mock('@librechat/api', () => ({
  ensureRequiredCollectionsExist: jest.fn().mockResolvedValue(undefined),
  matchModelName: jest.fn(),
  findMatchingPattern: jest.fn(),
}));
jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));
jest.mock('~/cache/getLogStores', () => jest.fn());

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createMethods, runAsSystem } = require('@librechat/data-schemas');

describe('shared link permission migration tenant isolation', () => {
  let server;
  let migrate;
  let AclEntry;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    ({ migrateSharedLinkPermissions: migrate } = require('../migrate-shared-link-permissions'));
    AclEntry = mongoose.models.AclEntry;
    await runAsSystem(async () => createMethods(mongoose).seedDefaultRoles());
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  it('does not overwrite B grants that reference an A resource', async () => {
    const owner = new mongoose.Types.ObjectId();
    const link = new mongoose.Types.ObjectId();
    await mongoose.connection.db.collection('sharedlinks').insertOne({
      _id: link,
      shareId: 'share-a',
      conversationId: 'conversation-a',
      user: owner,
      tenantId: 'tenant-a',
      isPublic: true,
    });
    await AclEntry.collection.insertMany([
      {
        resourceType: 'sharedLink',
        resourceId: link,
        principalType: 'user',
        principalId: owner,
        tenantId: 'tenant-b',
        permBits: 73,
      },
      {
        resourceType: 'sharedLink',
        resourceId: link,
        principalType: 'public',
        tenantId: 'tenant-b',
        permBits: 74,
      },
    ]);
    const result = await migrate({ dryRun: false });
    expect(result.errors).toBe(0);
    const entries = await AclEntry.collection
      .find({ resourceType: 'sharedLink', resourceId: link })
      .toArray();
    expect(entries.filter((entry) => entry.tenantId === 'tenant-a')).toHaveLength(2);
    expect(
      entries
        .filter((entry) => entry.tenantId === 'tenant-b')
        .map((entry) => entry.permBits)
        .sort(),
    ).toEqual([73, 74]);
  });
});
