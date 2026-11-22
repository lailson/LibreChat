import { createHash } from 'node:crypto';
import type { Connection } from 'mongoose';
import type { ObjectId } from 'mongodb';
import { SYSTEM_TENANT_ID } from '~/config/tenantContext';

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

interface BackfillDocument {
  _id: ObjectId | string;
  tenantId?: string | null;
}

export interface TenantBackfillRow {
  collection: string;
  before: number;
  updated: number;
  after: number;
  conflicts: number;
  conflictIds: string[];
}

export interface TenantBackfillOptions {
  tenantId: string;
  dryRun?: boolean;
  /** Operational migration tuning, deliberately independent of application config. */
  batchSize?: number;
  invalidateUsers?: (ids: string[]) => Promise<void>;
}

// Unlike { tenantId: null }, this does not also match malformed arrays containing null.
const MISSING_TENANT = { $expr: { $in: [{ $type: '$tenantId' }, ['missing', 'null']] } };

function safeId(id: ObjectId | string): string {
  if (typeof id !== 'string') {
    return id.toHexString();
  }
  // String primary keys can embed user input. Never print them verbatim.
  return `sha256:${createHash('sha256').update(id).digest('hex')}`;
}

/**
 * Offline, single-stack migration. Stop all writers before calling; the preflight is not a lock.
 * Raw driver access is intentional: legacy documents are invisible to tenant-scoped models.
 * Only absent/null tenants are written. Operational failures propagate to the CLI's safe boundary.
 */
export async function backfillTenantId(
  connection: Connection,
  { tenantId, dryRun = true, batchSize = 500, invalidateUsers }: TenantBackfillOptions,
): Promise<{ ok: boolean; collections: TenantBackfillRow[] }> {
  if (!tenantId || tenantId === SYSTEM_TENANT_ID || !/^[-a-zA-Z0-9_.]{1,128}$/.test(tenantId)) {
    throw new Error('A valid tenant ID is required');
  }
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new Error('A positive integer batch size is required');
  }
  const db = connection.db;
  if (!db) {
    throw new Error('A connected database is required');
  }
  const conflicts = { $nor: [MISSING_TENANT, { $expr: { $eq: ['$tenantId', tenantId] } }] };
  const collections: TenantBackfillRow[] = [];
  for (const name of TENANT_BACKFILL_COLLECTIONS) {
    const collection = db.collection<BackfillDocument>(name);
    const before = await collection.countDocuments(MISSING_TENANT);
    const conflictIds: string[] = [];
    const cursor = collection.find(conflicts, { projection: { _id: 1 }, batchSize });
    try {
      for await (const document of cursor) {
        conflictIds.push(safeId(document._id));
      }
    } finally {
      await cursor.close();
    }
    collections.push({
      collection: name,
      before,
      after: before,
      updated: 0,
      conflicts: conflictIds.length,
      conflictIds,
    });
  }
  if (collections.some((row) => row.conflicts > 0)) {
    return { ok: false, collections };
  }
  if (dryRun) {
    return { ok: true, collections };
  }
  if (!invalidateUsers && collections.some((row) => row.collection === 'users' && row.before > 0)) {
    throw new Error('User cache invalidation is required');
  }

  for (const row of collections) {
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
          await invalidateUsers(ids.map(String));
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
    row.after = await collection.countDocuments(MISSING_TENANT);
  }
  // Verify all collections again, including ones processed before a possible concurrent write.
  for (const row of collections) {
    const collection = db.collection<BackfillDocument>(row.collection);
    row.after = await collection.countDocuments(MISSING_TENANT);
    row.conflictIds = (await collection.find(conflicts, { projection: { _id: 1 } }).toArray()).map(
      (document) => safeId(document._id),
    );
    row.conflicts = row.conflictIds.length;
  }
  return { ok: collections.every((row) => row.after === 0 && row.conflicts === 0), collections };
}
