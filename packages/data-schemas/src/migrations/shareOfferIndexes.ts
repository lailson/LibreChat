import type { Model } from 'mongoose';
import type { IShareOffer, IShareGrant } from '~/types';
import { createIndexesWithRetry } from '~/utils/retry';
import { runAsSystem } from '~/config/tenantContext';

const activeStatuses = ['pending', 'deferred', 'accepted', 'admin_direct'];

/** Run before enabling offer writes; a missing uniqueness constraint is unsafe. */
export async function migrateShareOfferIndexes(mongoose: typeof import('mongoose')): Promise<void> {
  const Offer = mongoose.models.ShareOffer as Model<IShareOffer>;
  const Grant = mongoose.models.ShareGrant as Model<IShareGrant>;
  if (!Offer || !Grant) throw new Error('Share models must be registered before migration');
  await runAsSystem(async () => {
    const duplicate = await Offer.aggregate([
      { $match: { status: { $in: activeStatuses } } },
      {
        $group: {
          _id: {
            resourceType: '$resourceType',
            resourceId: '$resourceId',
            recipientId: '$recipientId',
          },
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $limit: 1 },
    ]).read('primary');
    if (duplicate.length) throw new Error('Active share offers contain duplicate identities');
    await createIndexesWithRetry(Offer);
    await createIndexesWithRetry(Grant);
    await assertShareOfferIndexes(mongoose);
  });
}

/** Fail closed when an operator has not installed the required uniqueness indexes. */
export async function assertShareOfferIndexes(mongoose: typeof import('mongoose')): Promise<void> {
  const Offer = mongoose.models.ShareOffer as Model<IShareOffer>;
  const Grant = mongoose.models.ShareGrant as Model<IShareGrant>;
  if (!Offer || !Grant) throw new Error('Share models must be registered before validation');
  // Index metadata is read directly; no application data bypasses tenant isolation.
  // eslint-disable-next-line no-restricted-syntax
  const offerIndexes = await Offer.collection.indexes();
  // eslint-disable-next-line no-restricted-syntax
  const grantIndexes = await Grant.collection.indexes();
  const offerIndex = offerIndexes.find((index) => index.name === 'share_offer_active_unique');
  const grantIndex = grantIndexes.find((index) => index.name === 'share_grant_origin_unique');
  const statuses = offerIndex?.partialFilterExpression?.status?.$in;
  if (
    !offerIndex?.unique ||
    JSON.stringify(offerIndex.key) !==
      JSON.stringify({ resourceType: 1, resourceId: 1, recipientId: 1 }) ||
    Object.keys(offerIndex.partialFilterExpression ?? {}).join(',') !== 'status' ||
    Object.keys(offerIndex.partialFilterExpression?.status ?? {}).join(',') !== '$in' ||
    !Array.isArray(statuses) ||
    statuses.length !== activeStatuses.length ||
    !activeStatuses.every((status) => statuses.includes(status))
  ) {
    throw new Error('Active share offer uniqueness index is missing or invalid');
  }
  if (
    !grantIndex?.unique ||
    grantIndex.partialFilterExpression != null ||
    grantIndex.sparse === true ||
    JSON.stringify(grantIndex.key) !== JSON.stringify({ offerId: 1, resourceType: 1 })
  ) {
    throw new Error('Share grant origin uniqueness index is missing or invalid');
  }
}
