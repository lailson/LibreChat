import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import type {
  IShareOffer,
  IShareGrant,
  ShareOffer,
  ShareResourceType,
  ShareOfferStatus,
} from '~/types';
import { getTenantId, runAsSystem, tenantStorage } from '~/config/tenantContext';
import { assertShareOfferIndexes } from '~/migrations/shareOfferIndexes';
import logger from '~/config/winston';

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
type AdminDirectInput = CreateInput & {
  permBits: 1 | 3 | 19;
  /**
   * Runs with the offer's id before anything is written, so a direct grant is recorded before it
   * exists. When it throws, nothing is written and the error propagates.
   */
  beforeGrant?: (offerId: string) => Promise<void>;
};
type GrantQuery = {
  recipientId: string;
  resourceType: ShareResourceType | 'remoteAgent';
  resourceIds?: string[];
};
export type ShareOfferRecord = {
  id: string;
  resourceType: ShareResourceType;
  resourceId: string;
  senderId: string;
  recipientId: string;
  requestedRoleId: string;
  status: ShareOfferStatus;
  version: number;
  remindAt?: Date;
  createdAt: Date;
};
type ResourceRef = { resourceType: ShareResourceType; resourceId: string };
export type ShareOfferMethods = {
  findShareOffer: (offerId: string) => Promise<ShareOfferRecord | null>;
  findActiveShareOffer: (
    input: ResourceRef & { recipientId: string },
  ) => Promise<ShareOfferRecord | null>;
  listResourceShareGrants: (
    input: ResourceRef & { grantType?: ShareResourceType | 'remoteAgent' },
  ) => Promise<Array<{ offerId: string; recipientId: string; permBits: number; version: number }>>;
  listResourcePendingShareOffers: (input: ResourceRef) => Promise<
    Array<{
      offerId: string;
      recipientId: string;
      requestedRoleId: string;
      version: number;
      status: 'pending' | 'deferred';
    }>
  >;
  revokeResourceShareOffers: (input: ResourceRef) => Promise<number>;
  revokeUserShareOffers: (userId: string) => Promise<number>;
  listShareOfferInbox: (input: {
    recipientId: string;
    limit: number;
    /** Keyset cursor: returns offers strictly older than this one, newest first. */
    before?: { createdAt: Date; id: string };
  }) => Promise<ShareOfferRecord[]>;
  createShareOffer: (input: CreateInput) => Promise<CreateResult>;
  changeShareOfferRole: (
    input: RevokeId & { requestedRoleId: string; senderId: string; originGroupId?: string },
  ) => Promise<number | null>;
  createAdminDirectShareOffer: (input: AdminDirectInput) => Promise<CreateResult>;
  decideShareOffer: (
    input: OfferId & { decision: 'declined' | 'deferred'; remindAt?: Date },
  ) => Promise<DecisionResult>;
  acceptShareOffer: (input: OfferId & { permBits: 1 | 3 | 19 }) => Promise<DecisionResult>;
  revokeShareOffer: (input: RevokeId) => Promise<DecisionResult>;
  reconcileShareOffer: (offerId: string) => Promise<void>;
  recoverShareOffers: (input: { afterId?: string; limit: number }) => Promise<string | null>;
  recoverAllShareOffers: (input: { limit: number }) => Promise<number>;
  findActiveShareGrants: (
    input: GrantQuery,
  ) => Promise<Array<{ resourceId: string; permBits: number }>>;
};

/**
 * A direct grant failed part way and withdrawing it failed too, so part of it may be live.
 * Callers record this apart from a clean failure.
 */
export class ShareOfferRollbackError extends Error {
  readonly offerId: string;
  readonly grantError: unknown;
  constructor(offerId: string, grantError: unknown) {
    super(`Direct share grant ${offerId} failed and could not be withdrawn`);
    this.name = 'ShareOfferRollbackError';
    this.offerId = offerId;
    this.grantError = grantError;
  }
}

const ACTIVE_STATUSES: ShareOfferStatus[] = ['pending', 'deferred', 'accepted', 'admin_direct'];

/** The caller validates identity, policy, role and sender authority before calling accept. */
export function createShareOfferMethods(
  mongoose: typeof import('mongoose'),
  invalidatePromptGroupAccessContext?: () => Promise<void>,
): ShareOfferMethods {
  /** Resolved per call: hosts may build methods before registering the models. */
  const Offer = () => mongoose.models.ShareOffer as Model<IShareOffer>;
  const Grant = () => mongoose.models.ShareGrant as Model<IShareGrant>;

  function toRecord(offer: ShareOffer & { _id: Types.ObjectId }): ShareOfferRecord {
    return {
      id: String(offer._id),
      resourceType: offer.resourceType,
      resourceId: String(offer.resourceId),
      senderId: String(offer.senderId),
      recipientId: String(offer.recipientId),
      requestedRoleId: String(offer.requestedRoleId),
      status: offer.status,
      version: offer.version,
      remindAt: offer.remindAt,
      createdAt: offer.createdAt,
    };
  }

  async function findShareOffer(offerId: string): Promise<ShareOfferRecord | null> {
    const offer = await Offer().findById(offerId).read('primary').lean();
    return offer ? toRecord(offer) : null;
  }

  async function findActiveShareOffer(
    input: ResourceRef & { recipientId: string },
  ): Promise<ShareOfferRecord | null> {
    const offer = await Offer()
      .findOne({
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        recipientId: input.recipientId,
        status: { $in: ACTIVE_STATUSES },
      })
      .read('primary')
      .lean();
    return offer ? toRecord(offer) : null;
  }

  /**
   * Recipients whose access comes from an accepted or admin-direct offer on one resource. Like
   * the permission check, it needs both the active offer and its live grant row, so the sharing
   * dialog never shows access that the check would deny. `grantType` names the grant row to
   * require when it differs from the offer's type, as `remoteAgent` does for an agent offer.
   */
  async function listResourceShareGrants(
    input: ResourceRef & { grantType?: ShareResourceType | 'remoteAgent' },
  ): Promise<Array<{ offerId: string; recipientId: string; permBits: number; version: number }>> {
    const offers = await Offer()
      .find({
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        status: { $in: ['accepted', 'admin_direct'] },
        grantedPermBits: { $in: [1, 3] },
      })
      .select('_id recipientId grantedPermBits version')
      .read('primary')
      .lean();
    if (offers.length === 0) return [];
    const granted = await Grant()
      .find({
        offerId: { $in: offers.map((offer) => offer._id) },
        resourceType: input.grantType ?? input.resourceType,
        revokedAt: { $exists: false },
      })
      .select('offerId permBits')
      .read('primary')
      .lean();
    const liveBits = new Map(granted.map((grant) => [String(grant.offerId), grant.permBits]));
    return offers
      .filter((offer) => liveBits.get(String(offer._id)) === offer.grantedPermBits)
      .map((offer) => ({
        offerId: String(offer._id),
        recipientId: String(offer.recipientId),
        permBits: offer.grantedPermBits as number,
        version: offer.version,
      }));
  }

  /** Offers on one resource still waiting for their recipient, so sharers can see and cancel them. */
  async function listResourcePendingShareOffers(input: ResourceRef) {
    const offers = await Offer()
      .find({
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        status: { $in: ['pending', 'deferred'] },
      })
      .select('_id recipientId requestedRoleId version status')
      .read('primary')
      .lean();
    return offers.map((offer) => ({
      offerId: String(offer._id),
      recipientId: String(offer.recipientId),
      requestedRoleId: String(offer.requestedRoleId),
      version: offer.version,
      status: offer.status as 'pending' | 'deferred',
    }));
  }

  /**
   * Ends every live offer on a deleted resource through the same CAS revocation as the
   * route, so grants are retired and prompt access caches are invalidated per offer.
   */
  async function revokeResourceShareOffers(input: ResourceRef): Promise<number> {
    return revokeMatching(
      {
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        status: { $in: ACTIVE_STATUSES },
      },
      'Share offers kept changing while their resource was deleted',
    );
  }

  /**
   * Ends what a deleted account leaves behind: every live offer it received (and the access
   * behind it), and the undecided offers it sent, which could no longer be accepted anyway.
   */
  async function revokeUserShareOffers(userId: string): Promise<number> {
    return revokeMatching(
      {
        $or: [
          { recipientId: userId, status: { $in: ACTIVE_STATUSES } },
          { senderId: userId, status: { $in: ['pending', 'deferred'] } },
        ],
      },
      'Share offers kept changing while their user was deleted',
    );
  }

  async function revokeMatching(filter: Record<string, unknown>, churn: string): Promise<number> {
    let revoked = 0;
    for (let attempt = 0; attempt < 5; attempt++) {
      const offers = await Offer().find(filter).select('_id version').read('primary').lean();
      if (offers.length === 0) return revoked;
      for (const offer of offers) {
        const result = await revokeShareOffer({
          offerId: String(offer._id),
          version: offer.version,
        });
        if (result.ok) revoked++;
      }
    }
    throw new Error(churn);
  }

  async function listShareOfferInbox(input: {
    recipientId: string;
    limit: number;
    before?: { createdAt: Date; id: string };
  }): Promise<ShareOfferRecord[]> {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 500) {
      throw new Error('Invalid share offer inbox batch size');
    }
    const before = input.before;
    const offers = await Offer()
      .find({
        recipientId: input.recipientId,
        status: { $in: ['pending', 'deferred'] },
        ...(before && {
          $or: [
            { createdAt: { $lt: before.createdAt } },
            { createdAt: before.createdAt, _id: { $lt: new Types.ObjectId(before.id) } },
          ],
        }),
      })
      .sort({ createdAt: -1, _id: -1 })
      .limit(input.limit)
      .read('primary')
      .lean();
    return offers.map(toRecord);
  }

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
      const offer = await new (Offer())({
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

  /**
   * Re-asks an undecided offer with another role in place: it goes back to pending and its
   * version moves, so a decision taken on the old role fails its version check. Returns the new
   * version, or null when the offer is no longer at that version or no longer undecided. The
   * sharer who re-asks becomes the sender: the recipient consents to their request, and the accept
   * checks their authority.
   */
  async function changeShareOfferRole(
    input: RevokeId & { requestedRoleId: string; senderId: string; originGroupId?: string },
  ): Promise<number | null> {
    const offer = await Offer()
      .findOneAndUpdate(
        { _id: input.offerId, version: input.version, status: { $in: ['pending', 'deferred'] } },
        {
          $set: {
            requestedRoleId: input.requestedRoleId,
            senderId: input.senderId,
            status: 'pending',
            ...(input.originGroupId ? { originGroupId: input.originGroupId } : {}),
          },
          $unset: {
            remindAt: 1,
            decidedAt: 1,
            ...(input.originGroupId ? {} : { originGroupId: 1 }),
          },
          $inc: { version: 1 },
        },
        { new: true, runValidators: true },
      )
      .lean();
    return offer ? offer.version : null;
  }

  /**
   * Direct grants require server-side admin and tenant checks before this method. When writing
   * the grant fails part way, the offer is withdrawn by status (whatever its version) so no
   * partial grant stays live, and the error propagates; when the withdrawal fails too, it throws
   * ShareOfferRollbackError instead.
   */
  async function createAdminDirectShareOffer(input: AdminDirectInput): Promise<CreateResult> {
    await assertShareOfferIndexes(mongoose);
    const offerId = new Types.ObjectId();
    await input.beforeGrant?.(String(offerId));
    let offer: IShareOffer;
    try {
      offer = await new (Offer())({
        _id: offerId,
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
    let failure: unknown;
    try {
      await reconcileShareOffer(String(offer._id));
    } catch (error) {
      failure = error;
      try {
        await withdrawAdminDirectShareOffer(String(offer._id));
      } catch (withdrawError) {
        logger.error('[shareOffer] could not withdraw a partial direct grant', withdrawError);
        failure = new ShareOfferRollbackError(String(offer._id), error);
      }
    }
    /**
     * The grant's outcome is already decided here. A cache that cannot be invalidated makes its
     * reads bypass the cache, so it is logged; it must not turn a live grant into a failure or
     * hide a rollback that failed.
     */
    if (input.resourceType === 'promptGroup') {
      await invalidatePromptGroupAccessContext?.().catch((error: unknown) =>
        logger.error('[shareOffer] prompt access invalidation failed after a direct grant', error),
      );
    }
    if (failure !== undefined) throw failure;
    return { ok: true, offerId: String(offer._id) };
  }

  /** Ends a direct grant by its status rather than a pinned version, then retires its grants. */
  async function withdrawAdminDirectShareOffer(offerId: string): Promise<void> {
    await Offer().updateOne(
      { _id: offerId, status: 'admin_direct' },
      { $set: { status: 'revoked', decidedAt: new Date() }, $inc: { version: 1 } },
    );
    await reconcileShareOffer(offerId);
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
    const offer = await Offer()
      .findOneAndUpdate(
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
      )
      .lean();
    if (offer) {
      if (offer.resourceType === 'promptGroup') await invalidatePromptGroupAccessContext?.();
      return { ok: true, status: input.decision };
    }
    const current = await Offer()
      .findOne({ _id: input.offerId, recipientId: input.recipientId })
      .read('primary')
      .lean();
    if (!current) return { ok: false, error: { code: 'NOT_FOUND' } };
    if (
      current.status === input.decision &&
      current.version === input.version + 1 &&
      (input.decision === 'declined' || current.remindAt?.getTime() === input.remindAt?.getTime())
    ) {
      if (current.resourceType === 'promptGroup') await invalidatePromptGroupAccessContext?.();
      return { ok: true, status: input.decision };
    }
    return { ok: false, error: { code: 'CONFLICT' } };
  }

  /** Offer status is authoritative: grants without an active offer never confer access. */
  async function reconcileShareOffer(offerId: string): Promise<void> {
    const offer = await Offer().findById(offerId).read('primary').lean();
    if (!offer || ['revoked', 'cancelled', 'declined'].includes(offer.status)) {
      await retireGrants(offerId);
      return;
    }
    if (!['accepted', 'admin_direct'].includes(offer.status)) return;
    if (offer.tenantId && getTenantId() !== offer.tenantId) {
      throw new Error('Share offer recovery requires its tenant context');
    }
    if (![1, 3, 19].includes(offer.grantedPermBits as number)) {
      throw new Error('Active share offer has no valid permission snapshot');
    }
    const resourceTypes =
      offer.resourceType === 'agent' ? ['agent', 'remoteAgent'] : ['promptGroup'];
    await Promise.all(
      resourceTypes.map(async (resourceType) => {
        try {
          await Grant().updateOne(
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
          const existing = await Grant()
            .exists({ offerId: offer._id, resourceType })
            .read('primary');
          if (!existing) throw error;
        }
      }),
    );
    const stillActive = await Offer()
      .exists({
        _id: offer._id,
        status: { $in: ['accepted', 'admin_direct'] },
      })
      .read('primary');
    if (!stillActive) await retireGrants(offerId);
  }

  /** Only live rows: a grant already retired keeps the time it was really revoked. */
  async function retireGrants(offerId: string): Promise<void> {
    await Grant().updateMany(
      { offerId, revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date() } },
    );
  }

  async function acceptShareOffer(
    input: OfferId & { permBits: 1 | 3 | 19 },
  ): Promise<DecisionResult> {
    const accepted = await Offer()
      .findOneAndUpdate(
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
      )
      .lean();
    let resourceType = accepted?.resourceType;
    if (!accepted) {
      const existing = await Offer()
        .findOne({ _id: input.offerId, recipientId: input.recipientId })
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
      resourceType = existing.resourceType;
    }
    try {
      await reconcileShareOffer(input.offerId);
    } finally {
      if (resourceType === 'promptGroup') await invalidatePromptGroupAccessContext?.();
    }
    const current = await Offer()
      .findOne({ _id: input.offerId, recipientId: input.recipientId })
      .read('primary')
      .lean();
    if (!current || current.status !== 'accepted')
      return { ok: false, error: { code: 'CONFLICT' } };
    return { ok: true, status: 'accepted' };
  }

  /** Authorization for revocation is enforced by the service before this mutation. */
  async function revokeShareOffer(input: RevokeId): Promise<DecisionResult> {
    const current = await Offer().findById(input.offerId).read('primary').lean();
    if (!current) return { ok: false, error: { code: 'NOT_FOUND' } };
    if (
      (current.status === 'cancelled' || current.status === 'revoked') &&
      current.version === input.version + 1
    ) {
      try {
        await reconcileShareOffer(input.offerId);
      } finally {
        if (current.resourceType === 'promptGroup') await invalidatePromptGroupAccessContext?.();
      }
      return { ok: true, status: current.status };
    }
    const pending = current.status === 'pending' || current.status === 'deferred';
    const status = pending ? 'cancelled' : 'revoked';
    const result = await Offer().updateOne(
      {
        _id: input.offerId,
        version: input.version,
        status: { $in: pending ? ['pending', 'deferred'] : ['accepted', 'admin_direct'] },
      },
      { $set: { status, decidedAt: new Date(), version: input.version + 1 } },
    );
    if (result.modifiedCount === 0) {
      const current = await Offer().findById(input.offerId).read('primary').lean();
      if (!current) return { ok: false, error: { code: 'NOT_FOUND' } };
      return { ok: false, error: { code: 'CONFLICT' } };
    }
    try {
      await reconcileShareOffer(input.offerId);
    } finally {
      if (current.resourceType === 'promptGroup') await invalidatePromptGroupAccessContext?.();
    }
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
    const offers = await Offer()
      .find({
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

  /** Which of these user ids have no user row, read across tenants. */
  async function missingUsers(ids: string[]): Promise<Set<string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Set();
    const User = mongoose.models.User as Model<{ _id: Types.ObjectId }> | undefined;
    if (!User) return new Set();
    const found = await runAsSystem(() =>
      User.find({ _id: { $in: unique } })
        .select('_id')
        .read('primary')
        .lean()
        .exec(),
    );
    const present = new Set(found.map((user) => String(user._id)));
    return new Set(unique.filter((id) => !present.has(id)));
  }

  /**
   * Startup repair across every tenant: reads in the system context, then reconciles each offer
   * inside its own tenant. It visits the accepted and direct offers, so one whose grant write was
   * cut short gets its grant, and the offers behind a grant row still live, so an ended one loses
   * it; ended offers whose grants are already retired are not read. It also ends what a deleted
   * user left behind: the live offers they received and the undecided ones they sent. An offer
   * that fails is logged and skipped. Returns how many offers were reconciled or ended.
   */
  async function recoverAllShareOffers(input: { limit: number }): Promise<number> {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 500) {
      throw new Error('Invalid share offer recovery batch size');
    }
    let reconciled = 0;
    /**
     * Offers of a user deleted after the deletion's own revocation ran, or whose revocation
     * failed after the user row went: the deletion cannot be retried, so this pass ends them.
     */
    const endOrphanedOffer = async (
      offerId: Types.ObjectId,
      version: number,
      tenantId?: string,
    ) => {
      try {
        await tenantStorage.run({ tenantId }, () =>
          revokeShareOffer({ offerId: String(offerId), version }),
        );
        reconciled++;
      } catch (error) {
        logger.error(
          `[shareOffer] recovery could not end orphaned offer ${String(offerId)}`,
          error,
        );
      }
    };
    const reconcileIn = async (offerId: Types.ObjectId, tenantId?: string) => {
      try {
        await tenantStorage.run({ tenantId }, () => reconcileShareOffer(String(offerId)));
        reconciled++;
      } catch (error) {
        /** One offer that cannot be repaired must not leave the others unrepaired. */
        logger.error(`[shareOffer] recovery skipped offer ${String(offerId)}`, error);
      }
    };

    let afterId: Types.ObjectId | undefined;
    for (;;) {
      const offers = await runAsSystem(() =>
        Offer()
          .find({
            status: { $in: ACTIVE_STATUSES },
            ...(afterId ? { _id: { $gt: afterId } } : {}),
          })
          .sort({ _id: 1 })
          .limit(input.limit)
          .select('_id tenantId status version senderId recipientId')
          .read('primary')
          .lean()
          .exec(),
      );
      const gone = await missingUsers(
        offers.flatMap((offer) => [String(offer.recipientId), String(offer.senderId)]),
      );
      for (const offer of offers) {
        const undecided = offer.status === 'pending' || offer.status === 'deferred';
        /** What a deleted user leaves behind, as revokeUserShareOffers ends it. */
        if (
          gone.has(String(offer.recipientId)) ||
          (undecided && gone.has(String(offer.senderId)))
        ) {
          await endOrphanedOffer(offer._id, offer.version, offer.tenantId);
        } else if (!undecided) {
          await reconcileIn(offer._id, offer.tenantId);
        }
      }
      if (offers.length < input.limit) break;
      afterId = offers[offers.length - 1]._id;
    }

    let afterGrant: Types.ObjectId | undefined;
    for (;;) {
      const grants = await runAsSystem(() =>
        Grant()
          .find({
            revokedAt: { $exists: false },
            ...(afterGrant ? { _id: { $gt: afterGrant } } : {}),
          })
          .sort({ _id: 1 })
          .limit(input.limit)
          .select('_id offerId tenantId')
          .read('primary')
          .lean()
          .exec(),
      );
      const offerIds = [...new Set(grants.map((grant) => String(grant.offerId)))];
      const active = await runAsSystem(() =>
        Offer()
          .find({ _id: { $in: offerIds }, status: { $in: ['accepted', 'admin_direct'] } })
          .select('_id')
          .read('primary')
          .lean()
          .exec(),
      );
      const skip = new Set(active.map((offer) => String(offer._id)));
      for (const grant of grants) {
        const offerId = String(grant.offerId);
        if (skip.has(offerId)) continue;
        skip.add(offerId);
        await reconcileIn(grant.offerId, grant.tenantId);
      }
      if (grants.length < input.limit) return reconciled;
      afterGrant = grants[grants.length - 1]._id;
    }
  }

  async function findActiveShareGrants(input: {
    recipientId: string;
    resourceType: ShareResourceType | 'remoteAgent';
    resourceIds?: string[];
  }): Promise<Array<{ resourceId: string; permBits: number }>> {
    if (input.resourceIds?.length === 0) return [];
    const grants = await Grant()
      .aggregate<{ resourceId: Types.ObjectId; permBits: number }>([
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
            from: Offer().collection.name,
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
      ])
      .read('primary');
    return grants.map((grant) => ({
      resourceId: String(grant.resourceId),
      permBits: grant.permBits,
    }));
  }

  return {
    findShareOffer,
    findActiveShareOffer,
    listResourceShareGrants,
    listResourcePendingShareOffers,
    revokeResourceShareOffers,
    revokeUserShareOffers,
    listShareOfferInbox,
    createShareOffer,
    changeShareOfferRole,
    createAdminDirectShareOffer,
    decideShareOffer,
    acceptShareOffer,
    revokeShareOffer,
    reconcileShareOffer,
    recoverShareOffers,
    recoverAllShareOffers,
    findActiveShareGrants,
  };
}
