const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('~/db/models', () => {
  const mongoose = require('mongoose');
  return require('@librechat/data-schemas').createModels(mongoose);
});

describe('orphaned agent files migration across tenants', () => {
  let server;
  let migrate;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ migrateOrphanedAgentFiles: migrate } = require('../migrate-orphaned-agent-files'));
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  it('does not treat a file in B as a live reference for A', async () => {
    const agents = mongoose.connection.db.collection('agents');
    const files = mongoose.connection.db.collection('files');
    await agents.insertMany([
      {
        id: 'agent-a',
        name: 'A',
        tenantId: 'tenant-a',
        tool_resources: { file_search: { file_ids: ['shared-id'] } },
      },
      {
        id: 'agent-b',
        name: 'B',
        tenantId: 'tenant-b',
        tool_resources: { file_search: { file_ids: ['shared-id'] } },
      },
    ]);
    await files.insertOne({ file_id: 'shared-id', tenantId: 'tenant-b' });
    const result = await migrate({ dryRun: false });
    expect(result).toMatchObject({ agentsUpdated: 1, totalOrphansRemoved: 1, errors: 0 });
    const rows = await agents.find({}).sort({ tenantId: 1 }).toArray();
    expect(rows[0].tool_resources.file_search.file_ids).toEqual([]);
    expect(rows[1].tool_resources.file_search.file_ids).toEqual(['shared-id']);
  });
});
