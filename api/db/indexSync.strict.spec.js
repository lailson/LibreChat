/**
 * Task #650 (gap G4 of the tenant audit): the boot sync of Meilisearch under
 * TENANT_ISOLATION_STRICT.
 *
 * `indexSync()` starts at boot outside any request, so no tenant is in context. In strict mode
 * its reads through the tenant-isolated Message and Conversation models used to fail closed,
 * after it had already written to Meili and reset `_meiliIndex`: nothing was reindexed and
 * nothing was purged.
 *
 * Proves, with real models on an in-memory Mongo and an in-memory stand-in for Meili:
 * - a boot sync indexes the pending documents of every tenant;
 * - a changed index setting, or `config/reset-meili-sync.js` (which calls `batchResetMeiliFlags`),
 *   followed by a boot reindexes every tenant;
 * - a message removed by the TTL monitor (no hook runs) leaves the index on the next full sync;
 * - the direct fallback without a flows cache, and the delayed index-creation retry after a
 *   "not found" error, also index every tenant: the retry runs in a timer, so it only works if
 *   the system context wraps the whole of `indexSync`, not just `performSync`;
 * - no write crosses tenants: the purge of a tenant-A message leaves tenant B's documents in the
 *   index and marked as indexed, and every document keeps its own `tenantId`.
 *
 * Does not prove: behaviour against a real Meilisearch (the `Tests (tenant invasion)` job covers
 * search isolation), nor when a boot decides a full sync is due; that threshold logic is covered
 * by `indexSync.spec.js` and is unchanged here.
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

/** One shared document store per index uid, so the plugin and indexSync see the same index. */
const mockMeiliIndexes = new Map();

jest.mock('meilisearch', () => {
  const getIndex = (uid) => {
    if (!mockMeiliIndexes.has(uid)) {
      mockMeiliIndexes.set(uid, { settings: {}, docs: new Map(), primaryKey: undefined });
    }
    return mockMeiliIndexes.get(uid);
  };
  const task = () => Promise.resolve({ taskUid: 1 });
  const keyOf = (state, doc) => doc[state.primaryKey ?? Object.keys(doc)[0]];
  const put = (state, docs, primaryKey) => {
    state.primaryKey = state.primaryKey ?? primaryKey?.primaryKey;
    for (const doc of docs) {
      const id = String(keyOf(state, doc));
      state.docs.set(id, { ...state.docs.get(id), ...doc });
    }
    return task();
  };
  const createIndex = (uid) => {
    const state = getIndex(uid);
    return {
      uid,
      getRawInfo: () => Promise.resolve({ uid }),
      getSettings: () => Promise.resolve({ ...state.settings }),
      updateSettings: (settings) => {
        state.settings = { ...state.settings, ...settings };
        return task();
      },
      search: (_q, { limit = 20, offset = 0 } = {}) =>
        Promise.resolve({ hits: [...state.docs.values()].slice(offset, offset + limit) }),
      getDocuments: ({ limit = 20, offset = 0 } = {}) =>
        Promise.resolve({ results: [...state.docs.values()].slice(offset, offset + limit) }),
      addDocuments: (docs, options) => put(state, docs, options),
      addDocumentsInBatches: (docs, _size, options) => put(state, docs, options),
      updateDocuments: (docs, options) => put(state, docs, options),
      deleteDocument: (id) => {
        state.docs.delete(String(id));
        return task();
      },
      deleteDocuments: (ids) => {
        ids.forEach((id) => state.docs.delete(String(id)));
        return task();
      },
    };
  };
  return {
    MeiliSearch: jest.fn().mockImplementation(() => ({
      health: () => Promise.resolve({ status: 'available' }),
      index: createIndex,
      createIndex: (uid, { primaryKey } = {}) => {
        getIndex(uid).primaryKey = primaryKey;
        return task();
      },
      waitForTask: () => Promise.resolve({ status: 'succeeded' }),
    })),
  };
});

/** Set to false to boot without a flows cache, which takes the direct `performSync` fallback. */
let mockFlowsAvailable = true;

jest.mock('~/cache', () => {
  const { Keyv } = require('keyv');
  const flows = new Keyv();
  return { getLogStores: () => (mockFlowsAvailable ? flows : undefined) };
});

const TENANTS = ['tenant-a', 'tenant-b'];
const RETRY_WAIT_MS = 5000;
const POLL_MS = 50;

/** Polls until `check` resolves true or the wait runs out; the caller's expectations then decide. */
const waitFor = async (check) => {
  const deadline = Date.now() + RETRY_WAIT_MS;
  while (Date.now() < deadline && !(await check())) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
};

describe('indexSync at boot under TENANT_ISOLATION_STRICT', () => {
  const OLD_ENV = process.env;
  let mongoServer;
  let indexSync;
  let runAsSystem;
  let createModels;
  let batchResetMeiliFlags;
  let messages;
  let convos;

  beforeAll(async () => {
    process.env = {
      ...OLD_ENV,
      SEARCH: 'true',
      MEILI_HOST: 'http://meili.test',
      MEILI_MASTER_KEY: 'test-key',
      MEILI_SYNC_DELAY_MS: '0',
      TENANT_ISOLATION_STRICT: 'true',
    };
    delete process.env.MEILI_NO_SYNC;
    mongoose.set('autoIndex', false);
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    ({ createModels, runAsSystem } = require('@librechat/data-schemas'));
    createModels(mongoose);
    indexSync = require('./indexSync');
    ({ batchResetMeiliFlags } = require('./utils'));
    messages = mongoose.connection.db.collection('messages');
    convos = mongoose.connection.db.collection('conversations');
  }, 60000);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    process.env = OLD_ENV;
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  /** Raw driver, as the TTL monitor and the reset script write: no plugin, no hook. */
  const seed = async () => {
    const retained = { isTemporary: false, expiredAt: null, _meiliIndex: false };
    await messages.insertMany(
      TENANTS.map((tenantId) => ({
        messageId: `msg-${tenantId}`,
        conversationId: `convo-${tenantId}`,
        user: `user-${tenantId}`,
        text: `hello from ${tenantId}`,
        tenantId,
        ...retained,
      })),
    );
    await convos.insertMany(
      TENANTS.map((tenantId) => ({
        conversationId: `convo-${tenantId}`,
        user: `user-${tenantId}`,
        title: `title ${tenantId}`,
        tenantId,
        ...retained,
      })),
    );
  };

  /** Brings the index up to date through the plugin itself, independently of indexSync. */
  const indexAllAsSystem = () =>
    runAsSystem(async () => {
      await mongoose.models.Message.syncWithMeili();
      await mongoose.models.Conversation.syncWithMeili();
    });

  const indexedIds = (uid) => [...(mockMeiliIndexes.get(uid)?.docs.keys() ?? [])].sort();

  const expectTenantsIntact = async () => {
    for (const collection of [messages, convos]) {
      const docs = await collection.find({}).toArray();
      for (const doc of docs) {
        expect(doc.tenantId).toBe(doc.user.replace('user-', ''));
      }
    }
  };

  beforeEach(async () => {
    mockFlowsAvailable = true;
    await messages.deleteMany({});
    await convos.deleteMany({});
    for (const state of mockMeiliIndexes.values()) {
      state.docs.clear();
      state.settings = { filterableAttributes: ['user'] };
    }
  });

  it('runs strict: a model read without tenant context fails closed', async () => {
    await expect(mongoose.models.Message.countDocuments({})).rejects.toThrow(/\[TenantIsolation\]/);
  });

  it('indexes the pending messages and conversations of every tenant', async () => {
    await seed();

    await indexSync();

    expect(indexedIds('messages')).toEqual(['msg-tenant-a', 'msg-tenant-b']);
    expect(indexedIds('convos')).toEqual(['convo-tenant-a', 'convo-tenant-b']);
    expect(await messages.countDocuments({ _meiliIndex: true })).toBe(2);
    expect(await convos.countDocuments({ _meiliIndex: true })).toBe(2);
    await expectTenantsIntact();
  });

  it('reindexes every tenant when a changed index setting resets the flags', async () => {
    await seed();
    await indexAllAsSystem();
    for (const state of mockMeiliIndexes.values()) {
      state.settings = {};
    }

    await indexSync();

    expect(mockMeiliIndexes.get('messages').settings.filterableAttributes).toEqual(['user']);
    expect(indexedIds('messages')).toEqual(['msg-tenant-a', 'msg-tenant-b']);
    expect(indexedIds('convos')).toEqual(['convo-tenant-a', 'convo-tenant-b']);
    expect(await messages.countDocuments({ _meiliIndex: true })).toBe(2);
    expect(await convos.countDocuments({ _meiliIndex: true })).toBe(2);
  });

  it('reindexes every tenant after reset-meili-sync followed by a boot', async () => {
    await seed();
    await indexAllAsSystem();

    /* What config/reset-meili-sync.js does, after the Meili data was lost. */
    mockMeiliIndexes.get('messages').docs.clear();
    mockMeiliIndexes.get('convos').docs.clear();
    await batchResetMeiliFlags(messages);
    await batchResetMeiliFlags(convos);
    expect(await messages.countDocuments({ _meiliIndex: true })).toBe(0);

    await indexSync();

    expect(indexedIds('messages')).toEqual(['msg-tenant-a', 'msg-tenant-b']);
    expect(indexedIds('convos')).toEqual(['convo-tenant-a', 'convo-tenant-b']);
    expect(await messages.countDocuments({ _meiliIndex: true })).toBe(2);
    await expectTenantsIntact();
  });

  it('purges a TTL-expired message of one tenant and leaves the other tenant indexed', async () => {
    await seed();
    await indexAllAsSystem();
    expect(indexedIds('messages')).toEqual(['msg-tenant-a', 'msg-tenant-b']);
    /* The TTL monitor deletes the expired message without running any hook. */
    await messages.deleteOne({ messageId: 'msg-tenant-a' });
    /* A save whose Meili write failed leaves work for the boot, which then runs a full sync. */
    await messages.insertOne({
      messageId: 'msg-tenant-b-pending',
      conversationId: 'convo-tenant-b',
      user: 'user-tenant-b',
      text: 'pending in tenant-b',
      isTemporary: false,
      expiredAt: null,
      tenantId: 'tenant-b',
      _meiliIndex: false,
      _meiliIndexAttempted: true,
    });

    await indexSync();

    expect(indexedIds('messages')).toEqual(['msg-tenant-b', 'msg-tenant-b-pending']);
    expect(
      await messages
        .find({ _meiliIndex: true }, { projection: { messageId: 1, tenantId: 1 } })
        .sort({ messageId: 1 })
        .toArray(),
    ).toEqual([
      expect.objectContaining({ messageId: 'msg-tenant-b', tenantId: 'tenant-b' }),
      expect.objectContaining({ messageId: 'msg-tenant-b-pending', tenantId: 'tenant-b' }),
    ]);
    await expectTenantsIntact();
  });

  it('indexes every tenant through the direct fallback when the flows cache is missing', async () => {
    await seed();
    mockFlowsAvailable = false;

    await indexSync();

    expect(indexedIds('messages')).toEqual(['msg-tenant-a', 'msg-tenant-b']);
    expect(indexedIds('convos')).toEqual(['convo-tenant-a', 'convo-tenant-b']);
    expect(await messages.countDocuments({ _meiliIndex: true })).toBe(2);
    await expectTenantsIntact();
  });

  it('indexes every tenant in the delayed index-creation retry after a "not found" error', async () => {
    await seed();
    const { FlowStateManager } = require('@librechat/api');
    jest
      .spyOn(FlowStateManager.prototype, 'createFlowWithHandler')
      .mockRejectedValueOnce(new Error('Index `messages` not found.'));

    await indexSync();
    /* The retry is scheduled 750 ms later, outside the awaited call. */
    expect(indexedIds('messages')).toEqual([]);
    await waitFor(async () => (await convos.countDocuments({ _meiliIndex: true })) === 2);

    expect(indexedIds('messages')).toEqual(['msg-tenant-a', 'msg-tenant-b']);
    expect(indexedIds('convos')).toEqual(['convo-tenant-a', 'convo-tenant-b']);
    expect(await messages.countDocuments({ _meiliIndex: true })).toBe(2);
    await expectTenantsIntact();
  });
});
