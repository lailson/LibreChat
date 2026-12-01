import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { SchemaWithMeiliMethods } from '~/models/plugins/mongoMeili';
import { runAsSystem, tenantStorage } from '~/config/tenantContext';
import { _resetStrictCache } from '~/models/plugins/tenantIsolation';
import { createMessageModel } from '~/models/message';

jest.mock('meilisearch', () => ({
  MeiliSearch: jest.fn().mockImplementation(() => ({
    index: jest.fn().mockReturnValue({
      getRawInfo: jest.fn(),
      updateSettings: jest.fn(),
      addDocuments: jest.fn().mockResolvedValue({ taskUid: 1 }),
      updateDocuments: jest.fn().mockResolvedValue({ taskUid: 1 }),
      deleteDocument: jest.fn().mockResolvedValue({ taskUid: 1 }),
      deleteDocuments: jest.fn().mockResolvedValue({ taskUid: 1 }),
      getDocuments: jest.fn().mockResolvedValue({ results: [] }),
    }),
    waitForTask: jest.fn().mockResolvedValue({ status: 'succeeded' }),
  })),
}));

/**
 * Task #358, gap G4: `api/server/index.js` starts `indexSync()` outside any tenant context.
 * The Meili boot sync starts by counting documents through the tenant-isolated models, so
 * in strict mode it must fail closed before it reads or writes anything, and the same call
 * succeeds only when the caller re-enters as system.
 */
describe('Meili boot sync progress under TENANT_ISOLATION_STRICT', () => {
  const OLD_ENV = process.env;
  let mongoServer: MongoMemoryServer;
  let Message: mongoose.Model<unknown> & SchemaWithMeiliMethods;

  beforeAll(async () => {
    process.env = { ...OLD_ENV, MEILI_HOST: 'foo', MEILI_MASTER_KEY: 'bar' };
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    Message = createMessageModel(mongoose) as unknown as typeof Message;

    for (const tenantId of ['tenant-a', 'tenant-b']) {
      await tenantStorage.run({ tenantId }, () =>
        Message.collection.insertOne({
          messageId: `msg-${tenantId}`,
          conversationId: `convo-${tenantId}`,
          user: 'same-user',
          tenantId,
          _meiliIndex: false,
        }),
      );
    }
    process.env.TENANT_ISOLATION_STRICT = 'true';
    _resetStrictCache();
  });

  afterAll(async () => {
    process.env = OLD_ENV;
    _resetStrictCache();
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  it('rejects the progress read when no tenant context is active', async () => {
    await expect(Message.getSyncProgress()).rejects.toThrow(
      /\[TenantIsolation\] .* attempted without tenant context in strict mode/,
    );
  });

  it('counts every tenant when the caller runs as system', async () => {
    const progress = await runAsSystem(() => Message.getSyncProgress());

    expect(progress.totalDocuments).toBe(2);
    expect(progress.isComplete).toBe(false);
  });
});
