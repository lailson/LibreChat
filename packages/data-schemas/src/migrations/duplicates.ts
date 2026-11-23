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
      { $addFields: { tenantId: { $ifNull: ['$tenantId', tenantId] } } },
    ];
    // Apply partial filters AFTER the prospective stamp, including filters on tenantId itself.
    if (index.partialFilterExpression) {
      pipeline.push({ $match: index.partialFilterExpression });
    }
    const projection: Record<string, object | number> = { _id: 1 };
    const key: Record<string, string> = {};
    Object.keys(index.key).forEach((field, position) => {
      const alias = `k${position}`;
      // Deduplicate each document's multikey entries using the index's collation.
      projection[alias] = {
        $cond: [
          { $isArray: `$${field}` },
          { $setUnion: [`$${field}`, []] },
          { $ifNull: [`$${field}`, null] },
        ],
      };
      key[alias] = `$${alias}`;
    });
    pipeline.push({ $project: projection });
    // Multikey entries within one document do not conflict with themselves.
    for (const alias of Object.keys(key)) {
      pipeline.push({ $unwind: { path: `$${alias}`, preserveNullAndEmptyArrays: true } });
    }
    // tenantId is present after stamping, so a sparse compound tenant index includes every row.
    const cursor = collection.aggregate<{ _id: Record<string, unknown>; count: number }>(
      [
        ...pipeline,
        { $group: { _id: key, count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
      ],
      { collation: index.collation },
    );
    try {
      for await (const collision of cursor) {
        duplicates += collision.count;
        if (sample.size >= idLimit) {
          continue;
        }
        // Fetch a bounded sample separately; grouping IDs would apply collation to identity
        // and accumulating every ID would make memory proportional to the conflicting data.
        const match = Object.fromEntries(
          Object.entries(collision._id).map(([alias, value]) => [alias, { $eq: value }]),
        );
        const documents = await collection
          .aggregate<Pick<BackfillDocument, '_id'>>(
            [...pipeline, { $match: match }, { $limit: idLimit }, { $project: { _id: 1 } }],
            { collation: index.collation },
          )
          .toArray();
        for (const document of documents) {
          if (sample.size < idLimit) {
            sample.add(safeId(document._id));
          }
        }
      }
    } finally {
      await cursor.close();
    }
  }
  return { duplicates, duplicateIds: [...sample] };
}
