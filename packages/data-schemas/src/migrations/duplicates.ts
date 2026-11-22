import { MongoServerError } from 'mongodb';
import type { Collection, Binary, ObjectId } from 'mongodb';
import type { PipelineStage } from 'mongoose';

export type BackfillId = ObjectId | string | number | Binary;
export interface BackfillDocument {
  _id: BackfillId;
  tenantId?: string | null;
}

/** Reads installed constraints against the projected post-stamp documents; never writes. */
export async function findTenantDuplicates(
  collection: Collection<BackfillDocument>,
  tenantId: string,
  idLimit: number,
  safeId: (id: BackfillId) => string,
): Promise<{ duplicates: number; duplicateIds: string[] }> {
  const indexes = await collection.indexes().catch((error: Error) => {
    if (error instanceof MongoServerError && error.code === 26) {
      return [];
    }
    throw error;
  });
  let duplicates = 0;
  const sample = new Set<string>();
  for (const index of indexes) {
    if (!index.unique || !('tenantId' in index.key)) {
      continue;
    }
    if (Object.values(index.key).some((direction) => direction !== 1 && direction !== -1)) {
      throw new Error('Unsupported unique tenant index');
    }
    const pipeline: PipelineStage[] = [
      { $set: { tenantId: { $ifNull: ['$tenantId', tenantId] } } },
    ];
    // Apply partial filters AFTER the prospective stamp, including filters on tenantId itself.
    if (index.partialFilterExpression) {
      pipeline.push({ $match: index.partialFilterExpression });
    }
    const projection: Record<string, number | { $ifNull: [string, null] }> = { _id: 1 };
    const key: Record<string, string> = {};
    Object.keys(index.key).forEach((field, position) => {
      const alias = `k${position}`;
      projection[alias] = { $ifNull: [`$${field}`, null] };
      key[alias] = `$${alias}`;
    });
    pipeline.push({ $project: projection });
    // String primary keys must not become equal under the constraint's collation.
    // A per-document ordinal also keeps repeated multikey entries within one row distinct
    // from entries belonging to another document, without hashing identity.
    pipeline.push({
      $setWindowFields: { sortBy: { _id: 1 }, output: { ordinal: { $documentNumber: {} } } },
    });
    // Multikey entries within one document do not conflict with themselves.
    for (const alias of Object.keys(key)) {
      pipeline.push({ $unwind: { path: `$${alias}`, preserveNullAndEmptyArrays: true } });
    }
    pipeline.push(
      { $group: { _id: { key, document: '$ordinal' }, id: { $first: '$_id' } } },
      {
        $group: {
          _id: '$_id.key',
          count: { $sum: 1 },
          ids: { $firstN: { input: '$id', n: idLimit } },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $project: { _id: 0, ids: 1, count: 1 } },
    );
    // tenantId is present after stamping, so a sparse compound tenant index includes every row.
    const cursor = collection.aggregate<{ ids: BackfillId[]; count: number }>(pipeline, {
      collation: index.collation,
      allowDiskUse: true,
    });
    try {
      for await (const collision of cursor) {
        duplicates += collision.count;
        for (const id of collision.ids) {
          if (sample.size < idLimit) {
            sample.add(safeId(id));
          }
        }
      }
    } finally {
      await cursor.close();
    }
  }
  return { duplicates, duplicateIds: [...sample] };
}
