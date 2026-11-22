import { BSON, ObjectId } from 'mongodb';
import { createHmac, randomBytes } from 'node:crypto';
import type { Connection } from 'mongoose';
import type { BackfillDocument, BackfillId } from './duplicates';
import { SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { findTenantDuplicates } from './duplicates';

/** Audited against createModels; the coverage spec detects unclassified tenant models. */
export const TENANT_BACKFILL_COLLECTIONS = [
  'aclentries',
  'actions',
  'adminbalanceoperations',
  'agentapikeys',
  'agentcategories',
  'agentqueuedturns',
  'agentqueuedturnsequences',
  'agents',
  'agenttriggerdeliveries',
  'agenttriggerlanesequences',
  'agenttriggeruserpurges',
  'assistants',
  'balances',
  'banners',
  'chatprojects',
  'codeenvironments',
  'configs',
  'conversations',
  'conversationtags',
  'files',
  'groups',
  'keys',
  'mcpservers',
  'memoryentries',
  'messages',
  'pluginauths',
  'presets',
  'promptgroups',
  'prompts',
  'refreshtokenbridges',
  'roles',
  'scheduleruns',
  'schedules',
  'sessions',
  'sharedlinks',
  'sharegrants',
  'shareoffers',
  'skillfiles',
  'skills',
  'tokens',
  'toolcalls',
  'toolfavorites',
  'transactions',
  'users',
] as const;

export const TENANT_BACKFILL_EXCLUSIONS = {
  accessroles: 'Global permission definitions are an intentional fallback in accessRole methods.',
  systemgrants: 'Missing tenant identifies a platform-level capability grant.',
  auditlogs: 'Missing tenant identifies the platform audit chain; rewriting breaks integrity.',
  skillsyncstatuses: 'Missing tenant identifies app-wide YAML source status.',
} as const;

type BackfillCollection =
  | (typeof TENANT_BACKFILL_COLLECTIONS)[number]
  | keyof typeof TENANT_BACKFILL_EXCLUSIONS;
type BackfillPhase = 'preflight' | 'indexes' | 'write' | 'invalidate' | 'verify' | 'cache';

export class TenantBackfillError extends Error {
  constructor(
    readonly collection: BackfillCollection,
    readonly phase: BackfillPhase,
  ) {
    super(`Tenant backfill failed: collection=${collection} phase=${phase}`);
    this.name = 'TenantBackfillError';
  }
}

async function inPhase<T>(
  collection: BackfillCollection,
  phase: BackfillPhase,
  task: () => Promise<T>,
): Promise<T> {
  try {
    return await task();
  } catch (error) {
    if (error instanceof TenantBackfillError) {
      throw error;
    }
    throw new TenantBackfillError(collection, phase);
  }
}

export interface TenantBackfillRow {
  collection: BackfillCollection;
  excluded: boolean;
  before: number;
  updated: number;
  after: number;
  conflicts: number;
  conflictIds: string[];
  duplicates: number;
  duplicateIds: string[];
}

export interface TenantBackfillOptions {
  tenantId: string;
  dryRun?: boolean;
  /** Operational migration tuning, deliberately independent of application config. */
  batchSize?: number;
  /** Bounded diagnostic sample; never a limit on the documents checked or updated. */
  idLimit?: number;
  invalidateUsers?: (ids: string[]) => Promise<void>;
}

// Unlike { tenantId: null }, this does not also match malformed arrays containing null.
const MISSING_TENANT = { $expr: { $in: [{ $type: '$tenantId' }, ['missing', 'null']] } };

/**
 * Offline, single-stack migration. Stop all writers before calling; the preflight is not a lock.
 * Raw driver access is intentional: legacy documents are invisible to tenant-scoped models.
 * Only absent/null tenants are written. Operational failures propagate to the CLI's safe boundary.
 */
export async function backfillTenantId(
  connection: Connection,
  {
    tenantId,
    dryRun = true,
    batchSize = 500,
    idLimit = 20,
    invalidateUsers,
  }: TenantBackfillOptions,
): Promise<{ ok: boolean; collections: TenantBackfillRow[] }> {
  if (!tenantId || tenantId === SYSTEM_TENANT_ID || !/^[-a-zA-Z0-9_.]{1,128}$/.test(tenantId)) {
    throw new Error('A valid tenant ID is required');
  }
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new Error('A positive integer batch size is required');
  }
  if (!Number.isSafeInteger(idLimit) || idLimit < 1 || idLimit > 1000) {
    throw new Error('ID sample limit must be an integer from 1 to 1000');
  }
  const db = connection.db;
  if (!db) {
    throw new Error('A connected database is required');
  }
  const conflicts = { $nor: [MISSING_TENANT, { $expr: { $eq: ['$tenantId', tenantId] } }] };
  const salt = randomBytes(32);
  const safeId = (id: BackfillId): string =>
    id instanceof ObjectId
      ? id.toHexString()
      : `hmac-sha256:${createHmac('sha256', salt)
          .update(BSON.EJSON.stringify(id, { relaxed: false }))
          .digest('hex')}`;
  const readConflicts = async (name: BackfillCollection) => {
    const collection = db.collection<BackfillDocument>(name);
    const count = await collection.countDocuments(conflicts);
    const sample = await collection
      .find(conflicts, { projection: { _id: 1 } })
      .limit(idLimit)
      .toArray();
    return { conflicts: count, conflictIds: sample.map((document) => safeId(document._id)) };
  };
  const collections: TenantBackfillRow[] = [];
  const excluded = Object.keys(
    TENANT_BACKFILL_EXCLUSIONS,
  ) as (keyof typeof TENANT_BACKFILL_EXCLUSIONS)[];
  for (const name of [...TENANT_BACKFILL_COLLECTIONS, ...excluded]) {
    await inPhase(name, 'preflight', async () => {
      const before = await db.collection(name).countDocuments(MISSING_TENANT);
      collections.push({
        collection: name,
        excluded: name in TENANT_BACKFILL_EXCLUSIONS,
        before,
        after: before,
        updated: 0,
        duplicates: 0,
        duplicateIds: [],
        ...(await readConflicts(name)),
      });
    });
  }
  if (collections.some((row) => row.conflicts > 0)) {
    return { ok: false, collections };
  }
  for (const row of collections) {
    if (!row.excluded && row.before > 0) {
      Object.assign(
        row,
        await inPhase(row.collection, 'indexes', () =>
          findTenantDuplicates(
            db.collection<BackfillDocument>(row.collection),
            tenantId,
            idLimit,
            safeId,
          ),
        ),
      );
    }
  }
  if (collections.some((row) => row.duplicates > 0)) {
    return { ok: false, collections };
  }
  if (dryRun) {
    return { ok: true, collections };
  }
  if (!invalidateUsers && collections.some((row) => row.collection === 'users' && row.before > 0)) {
    throw new Error('User cache invalidation is required');
  }

  for (const row of collections) {
    if (row.excluded) {
      continue;
    }
    await inPhase(row.collection, 'write', async () => {
      const collection = db.collection<BackfillDocument>(row.collection);
      const cursor = collection.find(MISSING_TENANT, { projection: { _id: 1 }, batchSize });
      const writeBatch = async (ids: BackfillDocument['_id'][]) => {
        try {
          const result = await collection.updateMany(
            { ...MISSING_TENANT, _id: { $in: ids } },
            { $set: { tenantId } },
          );
          row.updated += result.modifiedCount;
        } finally {
          // Also evict after partial driver failures; retrying the migration remains safe.
          if (row.collection === 'users' && invalidateUsers) {
            await inPhase(row.collection, 'invalidate', () => invalidateUsers(ids.map(String)));
          }
        }
      };
      try {
        let ids: BackfillDocument['_id'][] = [];
        for await (const document of cursor) {
          ids.push(document._id);
          if (ids.length === batchSize) {
            await writeBatch(ids);
            ids = [];
          }
        }
        if (ids.length > 0) {
          await writeBatch(ids);
        }
      } finally {
        await cursor.close();
      }
    });
  }
  // Verify all collections again, including ones processed before a possible concurrent write.
  for (const row of collections) {
    await inPhase(row.collection, 'verify', async () => {
      row.after = await db.collection(row.collection).countDocuments(MISSING_TENANT);
      Object.assign(row, await readConflicts(row.collection));
    });
  }
  return {
    ok: collections.every((row) => (row.excluded || row.after === 0) && row.conflicts === 0),
    collections,
  };
}
