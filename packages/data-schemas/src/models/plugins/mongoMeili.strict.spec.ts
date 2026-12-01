import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { SchemaWithMeiliMethods } from '~/models/plugins/mongoMeili';
import { runAsSystem } from '~/config/tenantContext';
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
 * Its first read through a tenant-isolated model is `getSyncProgress()`, which in strict
 * mode must fail closed before it reads any document, and succeed only when the caller
 * re-enters as system.
 *
 * Proves: `getSyncProgress()` on the Message model rejects with `[TenantIsolation]` when no
 * context is active, and counts the documents of every tenant under `runAsSystem`.
 *
 * Does not prove: anything about `indexSync()` itself (`api/db/indexSync.js` is not run
 * here), nor the writes it makes before this read — `ensureFilterableAttributes` updating
 * Meili settings and deleting documents without `user`, and `batchResetMeiliFlags` clearing
 * `_meiliIndex` on the raw collection — which bypass the plugin and are not blocked by strict
 * mode. It does not cover the Conversation model, and Meilisearch is mocked.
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

    /** Raw driver: the plugin is bypassed, so each seed carries its `tenantId` explicitly. */
    await Message.collection.insertMany(
      ['tenant-a', 'tenant-b'].map((tenantId) => ({
        messageId: `msg-${tenantId}`,
        conversationId: `convo-${tenantId}`,
        user: 'same-user',
        tenantId,
        _meiliIndex: false,
      })),
    );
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
