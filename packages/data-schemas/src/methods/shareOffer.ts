import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import type { IShareOffer, IShareGrant, ShareResourceType } from '~/types';
import { assertShareOfferIndexes } from '~/migrations/shareOfferIndexes';
import { getTenantId } from '~/config/tenantContext';

type DecisionResult =
  | { ok: true; status: 'accepted' | 'revoked' | 'cancelled' | 'declined' | 'deferred' }
  | { ok: false; error: { code: 'NOT_FOUND' | 'CONFLICT' } };

type OfferId = { offerId: string; recipientId: string; version: number };
type RevokeId = { offerId: string; version: number };
type CreateInput = {
  resourceType: ShareResourceType;
  resourceId: string;
  senderId: string;
  recipientId: string;
  requestedRoleId: string;
  originGroupId?: string;
};
type CreateResult = { ok: true; offerId: string } | { ok: false; error: { code: 'CONFLICT' } };
type GrantQuery = {
  recipientId: string;
  resourceType: ShareResourceType | 'remoteAgent';
  resourceIds?: string[];
};
export type ShareOfferMethods = {
  createShareOffer: (input: CreateInput) => Promise<CreateResult>;
  createAdminDirectShareOffer: (input: CreateInput & { permBits: 1 | 3 }) => Promise<CreateResult>;
  decideShareOffer: (
    input: OfferId & { decision: 'declined' | 'deferred'; remindAt?: Date },
  ) => Promise<DecisionResult>;
  acceptShareOffer: (input: OfferId & { permBits: 1 | 3 }) => Promise<DecisionResult>;
  revokeShareOffer: (input: RevokeId) => Promise<DecisionResult>;
  reconcileShareOffer: (offerId: string) => Promise<void>;
  recoverShareOffers: (input: { afterId?: string; limit: number }) => Promise<string | null>;
  findActiveShareGrants: (
    input: GrantQuery,
  ) => Promise<Array<{ resourceId: string; permBits: number }>>;
};

/** The caller validates identity, policy, role and sender authority before calling accept. */
export function createShareOfferMethods(mongoose: typeof import('mongoose')): ShareOfferMethods {
  const Offer = mongoose.models.ShareOffer as Model<IShareOffer>;
  const Grant = mongoose.models.ShareGrant as Model<IShareGrant>;

  async function createShareOffer(input: {
    resourceType: ShareResourceType;
    resourceId: string;
    senderId: string;
    recipientId: string;
    requestedRoleId: string;
    originGroupId?: string;
  }): Promise<{ ok: true; offerId: string } | { ok: false; error: { code: 'CONFLICT' } }> {
    await assertShareOfferIndexes(mongoose);
    try {
      const offer = await new Offer({
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        senderId: input.senderId,
        recipientId: input.recipientId,
        requestedRoleId: input.requestedRoleId,
        originGroupId: input.originGroupId,
        status: 'pending',
        version: 0,
      }).save();
      return { ok: true, offerId: String(offer._id) };
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 11000)
        return { ok: false, error: { code: 'CONFLICT' } };
      throw error;
    }
  }

  /** Direct grants require server-side admin and tenant checks before this method. */
  async function createAdminDirectShareOffer(input: {
    resourceType: ShareResourceType;
    resourceId: string;
    senderId: string;
    recipientId: string;
    requestedRoleId: string;
    originGroupId?: string;
    permBits: 1 | 3;
  }): Promise<{ ok: true; offerId: string } | { ok: false; error: { code: 'CONFLICT' } }> {
    await assertShareOfferIndexes(mongoose);
    let offer: IShareOffer;
    try {
      offer = await new Offer({
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        senderId: input.senderId,
        recipientId: input.recipientId,
        requestedRoleId: input.requestedRoleId,
        originGroupId: input.originGroupId,
        status: 'admin_direct',
        grantedPermBits: input.permBits,
        decidedAt: new Date(),
        version: 0,
      }).save();
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 11000)
        return { ok: false, error: { code: 'CONFLICT' } };
      throw error;
    }
    await reconcileShareOffer(String(offer._id));
    return { ok: true, offerId: String(offer._id) };
  }

  async function decideShareOffer(
    input: OfferId & { decision: 'declined' | 'deferred'; remindAt?: Date },
  ): Promise<DecisionResult> {
    if (
      input.decision === 'deferred' &&
      (!input.remindAt || !Number.isFinite(input.remindAt.getTime()))
    ) {
      throw new Error('Deferred offer requires a valid reminder time');
    }
    const offer = await Offer.findOneAndUpdate(
      {
        _id: input.offerId,
        recipientId: input.recipientId,
        version: input.version,
        status: { $in: ['pending', 'deferred'] },
      },
      {
        $set: {
          status: input.decision,
          decidedAt: new Date(),
          ...(input.decision === 'deferred' ? { remindAt: input.remindAt } : {}),
        },
        ...(input.decision === 'declined' ? { $unset: { remindAt: 1 } } : {}),
        $inc: { version: 1 },
      },
      { new: true, runValidators: true },
    ).lean();
    if (offer) return { ok: true, status: input.decision };
    const current = await Offer.findOne({ _id: input.offerId, recipientId: input.recipientId })
      .read('primary')
      .lean();
    if (!current) return { ok: false, error: { code: 'NOT_FOUND' } };
    if (
      current.status === input.decision &&
      current.version === input.version + 1 &&
      (input.decision === 'declined' || current.remindAt?.getTime() === input.remindAt?.getTime())
    ) {
      return { ok: true, status: input.decision };
    }
    return { ok: false, error: { code: 'CONFLICT' } };
  }

  /** Offer status is authoritative: grants without an active offer never confer access. */
  async function reconcileShareOffer(offerId: string): Promise<void> {
    const offer = await Offer.findById(offerId).read('primary').lean();
    if (!offer || ['revoked', 'cancelled', 'declined'].includes(offer.status)) {
      await Grant.updateMany({ offerId }, { $set: { revokedAt: new Date() } });
      return;
    }
    if (!['accepted', 'admin_direct'].includes(offer.status)) return;
    if (offer.tenantId && getTenantId() !== offer.tenantId) {
      throw new Error('Share offer recovery requires its tenant context');
    }
    if (offer.grantedPermBits !== 1 && offer.grantedPermBits !== 3) {
      throw new Error('Active share offer has no valid permission snapshot');
    }
    const resourceTypes =
      offer.resourceType === 'agent' ? ['agent', 'remoteAgent'] : ['promptGroup'];
    await Promise.all(
      resourceTypes.map(async (resourceType) => {
        try {
          await Grant.updateOne(
            { offerId: offer._id, resourceType },
            {
              $setOnInsert: {
                resourceId: offer.resourceId,
                recipientId: offer.recipientId,
                senderId: offer.senderId,
                originGroupId: offer.originGroupId,
                permBits: offer.grantedPermBits,
              },
            },
            { upsert: true, runValidators: true },
          );
        } catch (error) {
          if (!(error instanceof Error) || !('code' in error) || error.code !== 11000) throw error;
          const existing = await Grant.exists({ offerId: offer._id, resourceType }).read('primary');
          if (!existing) throw error;
        }
      }),
    );
    const stillActive = await Offer.exists({
      _id: offer._id,
      status: { $in: ['accepted', 'admin_direct'] },
    }).read('primary');
    if (!stillActive) {
      await Grant.updateMany({ offerId: offer._id }, { $set: { revokedAt: new Date() } });
    }
  }

  async function acceptShareOffer(input: OfferId & { permBits: 1 | 3 }): Promise<DecisionResult> {
    const accepted = await Offer.findOneAndUpdate(
      {
        _id: input.offerId,
        recipientId: input.recipientId,
        status: { $in: ['pending', 'deferred'] },
        version: input.version,
      },
      {
        $set: { status: 'accepted', decidedAt: new Date(), grantedPermBits: input.permBits },
        $unset: { remindAt: 1 },
        $inc: { version: 1 },
      },
      { new: true, runValidators: true },
    ).lean();
    if (!accepted) {
      const existing = await Offer.findOne({ _id: input.offerId, recipientId: input.recipientId })
        .read('primary')
        .lean();
      if (!existing) return { ok: false, error: { code: 'NOT_FOUND' } };
      if (
        existing.status !== 'accepted' ||
        existing.version !== input.version + 1 ||
        existing.grantedPermBits !== input.permBits
      ) {
        return { ok: false, error: { code: 'CONFLICT' } };
      }
    }
    await reconcileShareOffer(input.offerId);
    const current = await Offer.findOne({ _id: input.offerId, recipientId: input.recipientId })
      .read('primary')
      .lean();
    if (!current || current.status !== 'accepted')
      return { ok: false, error: { code: 'CONFLICT' } };
    return { ok: true, status: 'accepted' };
  }

  /** Authorization for revocation is enforced by the service before this mutation. */
  async function revokeShareOffer(input: RevokeId): Promise<DecisionResult> {
    const current = await Offer.findById(input.offerId).read('primary').lean();
    if (!current) return { ok: false, error: { code: 'NOT_FOUND' } };
    if (
      (current.status === 'cancelled' || current.status === 'revoked') &&
      current.version === input.version + 1
    ) {
      await reconcileShareOffer(input.offerId);
      return { ok: true, status: current.status };
    }
    const pending = current.status === 'pending' || current.status === 'deferred';
    const status = pending ? 'cancelled' : 'revoked';
    const result = await Offer.updateOne(
      {
        _id: input.offerId,
        version: input.version,
        status: { $in: pending ? ['pending', 'deferred'] : ['accepted', 'admin_direct'] },
      },
      { $set: { status, decidedAt: new Date(), version: input.version + 1 } },
    );
    if (result.modifiedCount === 0) {
      const current = await Offer.findById(input.offerId).read('primary').lean();
      if (!current) return { ok: false, error: { code: 'NOT_FOUND' } };
      return { ok: false, error: { code: 'CONFLICT' } };
    }
    await reconcileShareOffer(input.offerId);
    return { ok: true, status };
  }

  /** Call repeatedly per tenant after restart, advancing the returned cursor. */
  async function recoverShareOffers(input: {
    afterId?: string;
    limit: number;
  }): Promise<string | null> {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 500) {
      throw new Error('Invalid share offer recovery batch size');
    }
    const offers = await Offer.find({
      status: { $in: ['accepted', 'admin_direct', 'revoked', 'cancelled', 'declined'] },
      ...(input.afterId ? { _id: { $gt: new Types.ObjectId(input.afterId) } } : {}),
    })
      .sort({ _id: 1 })
      .limit(input.limit)
      .select('_id')
      .read('primary')
      .lean();
    for (const offer of offers) await reconcileShareOffer(String(offer._id));
    return offers.length === input.limit ? String(offers[offers.length - 1]._id) : null;
  }

  async function findActiveShareGrants(input: {
    recipientId: string;
    resourceType: ShareResourceType | 'remoteAgent';
    resourceIds?: string[];
  }): Promise<Array<{ resourceId: string; permBits: number }>> {
    if (input.resourceIds?.length === 0) return [];
    const grants = await Grant.aggregate<{ resourceId: Types.ObjectId; permBits: number }>([
      {
        $match: {
          recipientId: new Types.ObjectId(input.recipientId),
          resourceType: input.resourceType,
          ...(input.resourceIds && {
            resourceId: { $in: input.resourceIds.map((id) => new Types.ObjectId(id)) },
          }),
          revokedAt: { $exists: false },
        },
      },
      {
        $lookup: {
          // The model supplies the configured collection name; no driver call bypasses tenant middleware.
          // eslint-disable-next-line no-restricted-syntax
          from: Offer.collection.name,
          localField: 'offerId',
          foreignField: '_id',
          as: 'offer',
        },
      },
      { $unwind: '$offer' },
      {
        $match: {
          'offer.status': { $in: ['accepted', 'admin_direct'] },
          $expr: {
            $and: [
              { $eq: ['$offer.recipientId', '$recipientId'] },
              { $eq: ['$offer.resourceId', '$resourceId'] },
              {
                $or: [
                  { $eq: ['$offer.resourceType', '$resourceType'] },
                  {
                    $and: [
                      { $eq: ['$offer.resourceType', 'agent'] },
                      { $eq: ['$resourceType', 'remoteAgent'] },
                    ],
                  },
                ],
              },
              { $eq: [{ $ifNull: ['$offer.tenantId', null] }, { $ifNull: ['$tenantId', null] }] },
              { $eq: ['$offer.grantedPermBits', '$permBits'] },
            ],
          },
        },
      },
      { $project: { resourceId: 1, permBits: 1 } },
    ]).read('primary');
    return grants.map((grant) => ({
      resourceId: String(grant.resourceId),
      permBits: grant.permBits,
    }));
  }

  return {
    createShareOffer,
    createAdminDirectShareOffer,
    decideShareOffer,
    acceptShareOffer,
    revokeShareOffer,
    reconcileShareOffer,
    recoverShareOffers,
    findActiveShareGrants,
  };
}
