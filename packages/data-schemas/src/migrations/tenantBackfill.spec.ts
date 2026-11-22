import mongoose from 'mongoose';
import { Binary, UUID } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Collection } from 'mongodb';
import type { BackfillDocument } from './duplicates';
import {
  backfillTenantId,
  TENANT_BACKFILL_COLLECTIONS,
  TENANT_BACKFILL_EXCLUSIONS,
} from './tenantBackfill';
import { findTenantDuplicates } from './duplicates';
import { createModels } from '~/models';

let mongo: MongoMemoryServer;
const invalidateUsers = jest.fn(async (_ids: string[]) => undefined);

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri(), { autoIndex: false, autoCreate: false });
});
beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  invalidateUsers.mockClear();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

const run = (dryRun = true) =>
  backfillTenantId(mongoose.connection, {
    tenantId: 'tenant-a',
    dryRun,
    batchSize: 2,
    invalidateUsers,
  });

it('covers every isolated collection and explicitly classifies manual tenant models', () => {
  const models = createModels(mongoose);
  const classified = new Set([
    ...TENANT_BACKFILL_COLLECTIONS,
    ...Object.keys(TENANT_BACKFILL_EXCLUSIONS),
  ]);
  for (const model of Object.values(models)) {
    if ('tenantId' in model.schema.paths) {
      expect(classified.has(model.collection.collectionName)).toBe(true);
    }
  }
  const isolated = Object.values(models)
    .filter((model) => Reflect.get(model.schema, Symbol.for('librechat:tenantIsolation')) === true)
    .map((model) => model.collection.collectionName)
    .filter((name) => name !== 'accessroles');
  expect([...TENANT_BACKFILL_COLLECTIONS].sort()).toEqual(
    [...isolated, 'refreshtokenbridges'].sort(),
  );
});

it('defaults to dry-run, reports missing and null tenants, and never writes', async () => {
  await mongoose.connection
    .collection('users')
    .insertMany([{ email: 'private@example.test' }, { tenantId: null }, { tenantId: 'tenant-a' }]);
  const result = await backfillTenantId(mongoose.connection, { tenantId: 'tenant-a' });
  expect(result.ok).toBe(true);
  expect(result.collections.find((row) => row.collection === 'users')).toMatchObject({
    before: 2,
    updated: 0,
    after: 2,
    conflicts: 0,
  });
  expect(await mongoose.connection.collection('users').countDocuments({ tenantId: null })).toBe(2);
  expect(JSON.stringify(result)).not.toContain('private@example.test');
  expect(invalidateUsers).not.toHaveBeenCalled();
});

it('fills every collection in batches, invalidates users and is idempotent', async () => {
  for (const name of TENANT_BACKFILL_COLLECTIONS) {
    await mongoose.connection
      .collection(name)
      .insertMany([{}, { tenantId: null }, {}, { tenantId: 'tenant-a' }]);
  }
  await mongoose.connection.collection('accessroles').insertOne({ name: 'global' });
  const first = await run(false);
  expect(first.ok).toBe(true);
  for (const row of first.collections) {
    if (row.excluded) {
      expect(row.updated).toBe(0);
      continue;
    }
    expect(row).toMatchObject({ before: 3, updated: 3, after: 0, conflicts: 0 });
  }
  expect(invalidateUsers.mock.calls.flatMap(([ids]) => ids)).toHaveLength(3);
  expect(
    await mongoose.connection.collection('accessroles').countDocuments({ tenantId: null }),
  ).toBe(1);
  const second = await run(false);
  expect(second.ok).toBe(true);
  expect(
    second.collections.every((row) => row.updated === 0 && (row.excluded || row.before === 0)),
  ).toBe(true);
});

it.each([true, false])(
  'aborts the whole run before writing when another tenant exists (dryRun=%s)',
  async (dryRun) => {
    await mongoose.connection.collection('aclentries').insertOne({});
    const users = mongoose.connection.collection('users');
    const inserted = await users.insertMany([
      { tenantId: 'tenant-a' },
      { tenantId: 'tenant-b' },
      {},
    ]);
    const result = await run(dryRun);
    expect(result.ok).toBe(false);
    expect(result.collections.find((row) => row.collection === 'users')).toMatchObject({
      conflicts: 1,
      conflictIds: [inserted.insertedIds[1].toHexString()],
      updated: 0,
    });
    expect(
      await mongoose.connection.collection('aclentries').countDocuments({ tenantId: null }),
    ).toBe(1);
    expect(await users.countDocuments({ tenantId: 'tenant-b' })).toBe(1);
    expect(invalidateUsers).not.toHaveBeenCalled();
  },
);

it.each(['', '__SYSTEM__', ' tenant-a', 'a/b'])('rejects invalid tenant %s', async (tenantId) => {
  await expect(backfillTenantId(mongoose.connection, { tenantId })).rejects.toThrow('tenant');
});

it('requires cache invalidation before an execute can modify users', async () => {
  await mongoose.connection.collection('users').insertOne({});
  await expect(
    backfillTenantId(mongoose.connection, { tenantId: 'tenant-a', dryRun: false }),
  ).rejects.toThrow('invalidation');
  expect(await mongoose.connection.collection('users').countDocuments({ tenantId: null })).toBe(1);
});

it.each([0, -1, 1.5, NaN])('rejects invalid batch size %s', async (batchSize) => {
  await expect(
    backfillTenantId(mongoose.connection, { tenantId: 'tenant-a', batchSize }),
  ).rejects.toThrow('batch');
});

it('treats malformed tenant values as conflicts and hashes string primary keys', async () => {
  await mongoose.connection
    .collection<{ _id: string; tenantId: string }>('agenttriggerlanesequences')
    .insertOne({
      _id: 'private@example.test',
      tenantId: '',
    });
  await mongoose.connection
    .collection('users')
    .insertMany([{ tenantId: [null] }, { tenantId: ['tenant-a'] }, {}]);
  const result = await run(false);
  expect(result.ok).toBe(false);
  expect(result.collections.find((row) => row.collection === 'users')).toMatchObject({
    before: 1,
    conflicts: 2,
    updated: 0,
  });
  expect(
    result.collections.find((row) => row.collection === 'agenttriggerlanesequences')
      ?.conflictIds[0],
  ).toMatch(/^hmac-sha256:[a-f0-9]{64}$/);
  expect(JSON.stringify(result)).not.toContain('private@example.test');
});

it('propagates operational cache failures and does not claim completion', async () => {
  await mongoose.connection.collection('users').insertOne({});
  await expect(
    backfillTenantId(mongoose.connection, {
      tenantId: 'tenant-a',
      dryRun: false,
      invalidateUsers: async () => {
        throw new Error('cache unavailable');
      },
    }),
  ).rejects.toMatchObject({ collection: 'users', phase: 'invalidate' });
});

it('detects new legacy documents and conflicts during final verification', async () => {
  await mongoose.connection.collection('users').insertOne({});
  const result = await backfillTenantId(mongoose.connection, {
    tenantId: 'tenant-a',
    dryRun: false,
    invalidateUsers: async () => {
      await mongoose.connection.collection('aclentries').insertMany([{}, { tenantId: 'tenant-b' }]);
    },
  });
  expect(result.ok).toBe(false);
  expect(result.collections.find((row) => row.collection === 'aclentries')).toMatchObject({
    after: 1,
    conflicts: 1,
  });
});

it('rejects a disconnected database', async () => {
  await expect(
    backfillTenantId(mongoose.createConnection(), { tenantId: 'tenant-a' }),
  ).rejects.toThrow('connected database');
});

it.each([
  ['roles', { name: 1, tenantId: 1 }, { name: 'USER' }],
  ['users', { email: 1, tenantId: 1 }, { email: 'private@example.test' }],
  [
    'configs',
    { principalType: 1, principalId: 1, tenantId: 1 },
    { principalType: 'role', principalId: 'USER' },
  ],
  ['files', { filename: 1, tenantId: 1 }, { filename: 'private.txt' }],
] as const)(
  'aborts before any write on projected unique collisions in %s',
  async (name, keys, data) => {
    const collection = mongoose.connection.collection(name);
    await collection.createIndex(keys, { unique: true });
    const { insertedIds } = await collection.insertMany([
      { ...data },
      { ...data, tenantId: 'tenant-a' },
    ]);
    // This is the real E11000 that the preflight must prevent.
    await expect(
      collection.updateOne({ _id: insertedIds[0] }, { $set: { tenantId: 'tenant-a' } }),
    ).rejects.toMatchObject({ code: 11000 });
    await mongoose.connection.collection('aclentries').insertOne({});
    const result = await run(false);
    expect(result.ok).toBe(false);
    expect(result.collections.find((row) => row.collection === name)).toMatchObject({
      duplicates: 2,
      duplicateIds: expect.arrayContaining(Object.values(insertedIds).map(String)),
      updated: 0,
    });
    expect(
      await mongoose.connection.collection('aclentries').countDocuments({ tenantId: null }),
    ).toBe(1);
  },
);

it('checks partial indexes after stamping and honors index collation', async () => {
  const collection = mongoose.connection.collection('roles');
  await collection.createIndex(
    { name: 1, tenantId: 1 },
    {
      unique: true,
      partialFilterExpression: { tenantId: 'tenant-a' },
      collation: { locale: 'en', strength: 2 },
    },
  );
  await collection.insertMany([{ name: 'USER' }, { name: 'user', tenantId: 'tenant-a' }]);
  expect((await run(false)).ok).toBe(false);
  expect(await collection.countDocuments({ tenantId: null })).toBe(1);
});

it('does not collapse distinct string IDs under a case-insensitive index collation', async () => {
  const collection = mongoose.connection.collection<{
    _id: string;
    name: string;
    tenantId?: string;
  }>('roles');
  await collection.createIndex(
    { name: 1, tenantId: 1 },
    { unique: true, collation: { locale: 'en', strength: 2 } },
  );
  await collection.insertMany([
    { _id: 'OWNER', name: 'USER' },
    { _id: 'owner', name: 'USER', tenantId: 'tenant-a' },
  ]);
  const result = await run(false);
  expect(result.ok).toBe(false);
  expect(result.collections.find((row) => row.collection === 'roles')).toMatchObject({
    duplicates: 2,
    updated: 0,
  });
});

it('reports a partial batch failure safely and retries only remaining documents', async () => {
  const collection = mongoose.connection.collection('files');
  const { insertedIds } = await collection.insertMany([{}, {}, {}, {}, {}]);
  const original = mongoose.mongo.Collection.prototype.updateMany;
  const spy = jest
    .spyOn(mongoose.mongo.Collection.prototype, 'updateMany')
    .mockImplementationOnce(async function (
      this: Collection,
      ...args: Parameters<typeof original>
    ) {
      await original.call(this, { ...args[0], _id: insertedIds[0] }, args[1], args[2]);
      throw new Error('private@example.test driver payload');
    });
  await expect(run(false)).rejects.toMatchObject({
    collection: 'files',
    phase: 'write',
    message: 'Tenant backfill failed: collection=files phase=write',
  });
  spy.mockRestore();
  expect(await collection.countDocuments({ tenantId: 'tenant-a' })).toBe(1);
  const retry = await run(false);
  expect(retry.ok).toBe(true);
  expect(retry.collections.find((row) => row.collection === 'files')).toMatchObject({
    before: 4,
    updated: 4,
    after: 0,
  });
});

it.each(Object.keys(TENANT_BACKFILL_EXCLUSIONS))(
  'reads conflicts in excluded %s without writing it',
  async (name) => {
    await mongoose.connection.collection(name).insertMany([{}, { tenantId: 'tenant-b' }]);
    await mongoose.connection.collection('users').insertOne({});
    const result = await run(false);
    expect(result.ok).toBe(false);
    expect(result.collections.find((row) => row.collection === name)).toMatchObject({
      excluded: true,
      conflicts: 1,
      updated: 0,
    });
    expect(await mongoose.connection.collection('users').countDocuments({ tenantId: null })).toBe(
      1,
    );
  },
);

it('caps samples, supports BSON IDs and salts hashed identifiers per run', async () => {
  const collection = mongoose.connection.collection<{
    _id: string | number | Binary;
    tenantId: string;
  }>('files');
  await collection.insertMany([
    { _id: 'private@example.test', tenantId: 'tenant-b' },
    { _id: 123, tenantId: 'tenant-b' },
    { _id: new UUID(), tenantId: 'tenant-b' },
    { _id: new Binary(Buffer.from('private')), tenantId: 'tenant-b' },
  ]);
  const first = await run();
  const second = await run();
  const firstRow = first.collections.find((row) => row.collection === 'files')!;
  const secondRow = second.collections.find((row) => row.collection === 'files')!;
  expect(firstRow.conflicts).toBe(4);
  expect(firstRow.conflictIds).toHaveLength(4);
  expect(firstRow.conflictIds.every((id) => /^hmac-sha256:[a-f0-9]{64}$/.test(id))).toBe(true);
  expect(firstRow.conflictIds).not.toEqual(secondRow.conflictIds);
  const capped = await backfillTenantId(mongoose.connection, { tenantId: 'tenant-a', idLimit: 2 });
  expect(capped.collections.find((row) => row.collection === 'files')).toMatchObject({
    conflicts: 4,
    conflictIds: expect.any(Array),
  });
  expect(capped.collections.find((row) => row.collection === 'files')?.conflictIds).toHaveLength(2);
});

it('allows rows outside a partial unique index to be stamped', async () => {
  const collection = mongoose.connection.collection('files');
  await collection.createIndex(
    { filename: 1, tenantId: 1 },
    { unique: true, partialFilterExpression: { active: true } },
  );
  await collection.insertMany([
    { filename: 'same', active: false },
    { filename: 'same', active: true, tenantId: 'tenant-a' },
  ]);
  expect((await run(false)).ok).toBe(true);
});

it('detects sparse keys newly indexed by the tenant stamp', async () => {
  const collection = mongoose.connection.collection('files');
  await collection.createIndex({ filename: 1, tenantId: 1 }, { unique: true, sparse: true });
  await collection.insertMany([{}, { tenantId: 'tenant-a' }]);
  expect((await run(false)).ok).toBe(false);
});

it('deduplicates multikey entries within a document and bounds duplicate samples', async () => {
  const collection = mongoose.connection.collection('files');
  await collection.createIndex({ tags: 1, tenantId: 1 }, { unique: true });
  await collection.insertMany([
    { tags: ['same', 'same'] },
    { tags: ['same'], tenantId: 'tenant-a' },
  ]);
  const result = await backfillTenantId(mongoose.connection, { tenantId: 'tenant-a', idLimit: 1 });
  expect(result.ok).toBe(false);
  expect(result.collections.find((row) => row.collection === 'files')).toMatchObject({
    duplicates: 2,
  });
  expect(result.collections.find((row) => row.collection === 'files')?.duplicateIds).toHaveLength(
    1,
  );
});

it('distinguishes missing collections from failed index introspection', async () => {
  const missing = mongoose.connection.db!.collection<BackfillDocument>('absent');
  expect(await findTenantDuplicates(missing, 'tenant-a', 20, String)).toEqual({
    duplicates: 0,
    duplicateIds: [],
  });
  await mongoose.connection.collection('roles').insertOne({ name: 'USER' });
  const spy = jest
    .spyOn(mongoose.mongo.Collection.prototype, 'indexes')
    .mockRejectedValueOnce(new Error('private@example.test'));
  await expect(run(false)).rejects.toMatchObject({ collection: 'roles', phase: 'indexes' });
  spy.mockRestore();
  expect(await mongoose.connection.collection('roles').countDocuments({ tenantId: null })).toBe(1);
});

it.each([0, -1, 1.5, 1001, NaN])('rejects an unsafe ID sample limit %s', async (idLimit) => {
  await expect(
    backfillTenantId(mongoose.connection, { tenantId: 'tenant-a', idLimit }),
  ).rejects.toThrow('ID sample limit');
});
