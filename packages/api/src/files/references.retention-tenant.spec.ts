import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createMethods, runAsSystem } from '@librechat/data-schemas';
import type { IAuditLog } from '@librechat/data-schemas';
import { settleDeletedFiles } from './references';

describe('retention file cleanup tenant fence', () => {
  let mongo: MongoMemoryServer;
  let methods: ReturnType<typeof createMethods>;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    createModels(mongoose);
    methods = createMethods(mongoose);
  }, 60_000);
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });
  beforeEach(async () => {
    await mongoose.connection.db!.collection('agents').deleteMany({});
    await mongoose.connection.db!.collection('files').deleteMany({});
  });
  it.each([
    ['tenant-a', 'tenant-a'],
    ['legacy', undefined],
  ])(
    'cleans %s references while preserving another tenant with the same file id',
    async (_label, tenantId) => {
      const agents = mongoose.connection.db!.collection('agents');
      await agents.insertMany([
        {
          id: 'agent-b',
          tenantId: 'tenant-b',
          tool_resources: { file_search: { file_ids: ['same-id'] } },
        },
        {
          id: 'agent-target',
          ...(tenantId ? { tenantId } : {}),
          tool_resources: { file_search: { file_ids: ['same-id'] } },
        },
      ]);
      await mongoose.connection
        .db!.collection('files')
        .insertOne({ file_id: 'same-id', tenantId: 'tenant-b' });
      const deps = {
        removeAgentResourceFilesFromAllAgents: methods.removeAgentResourceFilesFromAllAgents,
        findExistingFileIds: methods.findExistingFileIds,
        recordAuditEntry: jest.fn(async () => ({}) as IAuditLog),
        logger: { error: jest.fn() },
      };
      await runAsSystem(() =>
        settleDeletedFiles(
          {
            req: {
              fileDeletionCause: 'retention',
              user: { id: 'user', ...(tenantId ? { tenantId } : {}) },
            },
            files: [{ file_id: 'same-id', ...(tenantId ? { tenantId } : {}) }],
            resolvedFileIds: ['same-id'],
          },
          deps,
        ),
      );
      const rows = await agents.find({}).toArray();
      expect(
        rows.find((row) => row.id === 'agent-target')?.tool_resources.file_search.file_ids,
      ).toEqual([]);
      expect(rows.find((row) => row.id === 'agent-b')?.tool_resources.file_search.file_ids).toEqual(
        ['same-id'],
      );
    },
  );
  it('does not let B records suppress cleanup of an already-absent A file', async () => {
    const agents = mongoose.connection.db!.collection('agents');
    await agents.insertMany([
      {
        id: 'agent-a',
        tenantId: 'tenant-a',
        tool_resources: { file_search: { file_ids: ['same-id'] } },
      },
      {
        id: 'agent-b',
        tenantId: 'tenant-b',
        tool_resources: { file_search: { file_ids: ['same-id'] } },
      },
    ]);
    await mongoose.connection
      .db!.collection('files')
      .insertOne({ file_id: 'same-id', tenantId: 'tenant-b' });
    await runAsSystem(() =>
      settleDeletedFiles(
        {
          req: { fileDeletionCause: 'retention', user: { id: 'user', tenantId: 'tenant-a' } },
          files: [],
          resolvedFileIds: ['same-id'],
        },
        {
          removeAgentResourceFilesFromAllAgents: methods.removeAgentResourceFilesFromAllAgents,
          findExistingFileIds: methods.findExistingFileIds,
          recordAuditEntry: jest.fn(async () => ({}) as IAuditLog),
          logger: { error: jest.fn() },
        },
      ),
    );
    const rows = await agents.find({}).sort({ tenantId: 1 }).toArray();
    expect(rows[0].tool_resources.file_search.file_ids).toEqual([]);
    expect(rows[1].tool_resources.file_search.file_ids).toEqual(['same-id']);
  });
});
