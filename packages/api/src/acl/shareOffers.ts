import { SYSTEM_TENANT_ID, ShareOfferRollbackError } from '@librechat/data-schemas';
import { PermissionBits, PrincipalType, ResourceType, SystemRoles } from 'librechat-data-provider';
import type {
  ShareOfferMethods,
  RecordAuditEntryInput,
  RecordAuditEntryOptions,
} from '@librechat/data-schemas';
import type { NextFunction, Response } from 'express';
import type { ServerRequest } from '~/types';
import { buildAuditContext } from '~/admin/context';

type ShareType = 'agent' | 'promptGroup';
type OfferRecord = Awaited<ReturnType<ShareOfferMethods['listShareOfferInbox']>>[number];
type Handler = (req: ServerRequest, res: Response, next: NextFunction) => Promise<void> | void;
type UserRecord = {
  _id: unknown;
  role?: string;
  tenantId?: string;
  name?: string;
  username?: string;
  email?: string;
  avatar?: string;
  idOnTheSource?: string;
  /** Set while the account is being deleted. */
  agentTriggerDeletionStartedAt?: Date;
};
type RoleRecord = {
  _id: unknown;
  accessRoleId: string;
  resourceType: string;
  permBits: number;
};

export type ShareOfferDeps = {
  offers: Pick<
    ShareOfferMethods,
    | 'findShareOffer'
    | 'findActiveShareOffer'
    | 'listShareOfferInbox'
    | 'createShareOffer'
    | 'changeShareOfferRole'
    | 'createAdminDirectShareOffer'
    | 'decideShareOffer'
    | 'acceptShareOffer'
    | 'revokeShareOffer'
  >;
  findUser: (filter: { _id: string }, fields: string) => Promise<UserRecord | null>;
  findRoleById: (roleId: string) => Promise<RoleRecord | null>;
  findRoleByIdentifier: (accessRoleId: string) => Promise<RoleRecord | null>;
  getAgent: (filter: { _id: string }) => Promise<unknown>;
  getPromptGroup: (filter: { _id: string }) => Promise<unknown>;
  getEffectivePermissions: (input: {
    userId: string;
    role?: string;
    resourceType: string;
    resourceId: string;
  }) => Promise<number>;
  recordAuditEntry: (
    input: RecordAuditEntryInput,
    options?: RecordAuditEntryOptions,
  ) => Promise<unknown>;
  logger: { error: (message: string, error?: unknown) => void };
};

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const SHARE_TYPES: readonly ShareType[] = [ResourceType.AGENT, ResourceType.PROMPTGROUP];
const GRANTABLE_BITS = new Set([
  PermissionBits.VIEW,
  PermissionBits.VIEW | PermissionBits.EDIT,
  PermissionBits.VIEW | PermissionBits.EDIT | PermissionBits.VIEW_INSIGHTS,
]);
const INBOX_LIMIT = 50;

type FlagConfig =
  | { config?: { shareOffers?: { enabled?: boolean; recoveryIntervalMinutes?: number } } }
  | null
  | undefined;

export function isShareOffersEnabled(appConfig: FlagConfig): boolean {
  return appConfig?.config?.shareOffers?.enabled === true;
}

/** New share-offer routes exist only while the flag is on; otherwise Express answers as before. */
export function requireShareOffersEnabled(
  req: ServerRequest,
  _res: Response,
  next: NextFunction,
): void {
  if (isShareOffersEnabled(req.config)) return next();
  return next('router');
}

const DEPLOYMENT_CHECK_TTL_MS = 30_000;

/**
 * Reads the flag from the deployment's base config, which needs no user, so it can run before
 * authentication and inside permission checks. The answer is memoized briefly per process because
 * permission checks run on every request; a config reload is seen within the TTL.
 */
export function createShareOffersDeploymentCheck(
  getAppConfig: (options: { baseOnly: true }) => Promise<FlagConfig>,
  ttlMs: number = DEPLOYMENT_CHECK_TTL_MS,
): () => Promise<boolean> {
  let cached: { value: Promise<boolean>; expiresAt: number } | undefined;
  return () => {
    const now = Date.now();
    if (cached && cached.expiresAt > now) return cached.value;
    const value = getAppConfig({ baseOnly: true }).then(isShareOffersEnabled);
    cached = { value, expiresAt: now + ttlMs };
    value.catch(() => {
      if (cached?.value === value) cached = undefined;
    });
    return value;
  };
}

const RECOVERY_BATCH = 200;
const RECOVERY_INTERVAL_MINUTES = 15;

type RecoveryDeps = {
  recoverAllShareOffers: ShareOfferMethods['recoverAllShareOffers'];
  /** The flag as the deployment's base config has it, read on every pass. */
  isDeployed: () => Promise<boolean>;
  isLeader: () => Promise<boolean>;
  logger: { info: (message: string) => void; error: (message: string, error?: unknown) => void };
};

/**
 * One recovery pass: repairs share grants left half-written by a crash (an accepted or direct
 * offer without its grant gets it, an ended one loses it) and ends the offers of deleted users.
 * It reads nothing while the deployment has the flag off, and only the leader runs it. A pass
 * still running makes the next one a no-op. Never throws.
 */
export function createShareOfferRecoveryPass(deps: RecoveryDeps): () => Promise<void> {
  let running = false;
  return async () => {
    if (running) return;
    running = true;
    try {
      if (!(await deps.isDeployed()) || !(await deps.isLeader())) return;
      const count = await deps.recoverAllShareOffers({ limit: RECOVERY_BATCH });
      deps.logger.info(`[shareOffers] recovery reconciled ${count} offers`);
    } catch (error) {
      deps.logger.error('[shareOffers] recovery failed', error);
    } finally {
      running = false;
    }
  };
}

/**
 * Runs a recovery pass at startup and then on every interval, so the repair does not depend on
 * which process holds the leader lease at boot: after a fast restart or a rolling deploy, the
 * lease of the process that died expires and the next leader's pass does the work.
 */
export function startShareOfferRecovery(appConfig: FlagConfig, deps: RecoveryDeps): NodeJS.Timeout {
  const minutes =
    appConfig?.config?.shareOffers?.recoveryIntervalMinutes ?? RECOVERY_INTERVAL_MINUTES;
  const pass = createShareOfferRecoveryPass(deps);
  void pass();
  const interval = setInterval(pass, minutes * 60_000);
  interval.unref?.();
  return interval;
}

/** Answers like a missing route, before authentication, while the deployment has the flag off. */
export function createShareOffersDeploymentGate(
  isDeployed: () => Promise<boolean>,
): (req: ServerRequest, res: Response, next: NextFunction) => Promise<void> {
  return async (_req, _res, next) => {
    try {
      return (await isDeployed()) ? next() : next('router');
    } catch (error) {
      return next(error);
    }
  };
}

/** Exposes the body's resource type to the share-policy middleware, which reads params. */
export function shareOfferResourceParam(
  req: ServerRequest,
  _res: Response,
  next: NextFunction,
): void {
  const resourceType = (req.body as { resourceType?: unknown } | undefined)?.resourceType;
  if (typeof resourceType === 'string' && isShareType(resourceType)) {
    (req.params as Record<string, string>).resourceType = resourceType;
  }
  next();
}

function isShareType(value: unknown): value is ShareType {
  return SHARE_TYPES.some((type) => type === value);
}

function isObjectId(value: unknown): value is string {
  return typeof value === 'string' && OBJECT_ID.test(value);
}

function parseVersion(value: unknown): number | null {
  const version = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof version === 'number' && Number.isInteger(version) && version >= 0 ? version : null;
}

const CURSOR = /^(\d{1,15})\.([a-f0-9]{24})$/i;

/** The inbox cursor is the last offer's creation time and id, so pages never skip a tie. */
function encodeCursor(offer: { createdAt: Date; id: string }): string {
  return `${new Date(offer.createdAt).getTime()}.${offer.id}`;
}

function parseCursor(value: unknown): { createdAt: Date; id: string } | null {
  const match = typeof value === 'string' ? CURSOR.exec(value) : null;
  return match ? { createdAt: new Date(Number(match[1])), id: match[2] } : null;
}

function fail(res: Response, status: number, code: string): void {
  res.status(status).json({ error: code });
}

function hasBits(bits: number, required: number): boolean {
  return (bits & required) === required;
}

function decisionStatus(code: 'NOT_FOUND' | 'CONFLICT'): number {
  return code === 'NOT_FOUND' ? 404 : 409;
}

type Target = {
  resourceType: ShareType;
  resourceId: string;
  recipientId: string;
  role: RoleRecord;
};

export function createShareOfferHandlers(deps: ShareOfferDeps): {
  send: Handler;
  inbox: Handler;
  accept: Handler;
  decline: Handler;
  defer: Handler;
  revoke: Handler;
  adminDirect: Handler;
} {
  async function resourceExists(resourceType: ShareType, resourceId: string): Promise<boolean> {
    const resource =
      resourceType === ResourceType.AGENT
        ? await deps.getAgent({ _id: resourceId })
        : await deps.getPromptGroup({ _id: resourceId });
    return resource != null;
  }

  /**
   * What the recipient needs to decide: who asks, for what and with which role. Each distinct
   * sender, resource and role is read once, all in parallel; a page holds at most 50 offers.
   */
  async function describeOffers(offers: OfferRecord[]) {
    const once = <T>(keys: string[], read: (key: string) => Promise<T>) =>
      Promise.all([...new Set(keys)].map(async (key) => [key, await read(key)] as const)).then(
        (entries) => new Map(entries),
      );
    const [senders, resources, roles] = await Promise.all([
      once(
        offers.map((offer) => offer.senderId),
        (id) => deps.findUser({ _id: id }, '_id name username'),
      ),
      once(
        offers.map((offer) => `${offer.resourceType}:${offer.resourceId}`),
        (key) => {
          const [type, id] = key.split(':');
          return (
            type === ResourceType.AGENT
              ? deps.getAgent({ _id: id })
              : deps.getPromptGroup({ _id: id })
          ) as Promise<{ name?: string } | null>;
        },
      ),
      once(
        offers.map((offer) => offer.requestedRoleId),
        (id) => deps.findRoleById(id),
      ),
    ]);
    return offers.map((offer) => {
      const sender = senders.get(offer.senderId);
      return {
        ...offer,
        senderName: sender?.name || sender?.username,
        resourceName: resources.get(`${offer.resourceType}:${offer.resourceId}`)?.name,
        accessRoleId: roles.get(offer.requestedRoleId)?.accessRoleId,
      };
    });
  }

  async function canShare(
    user: { id: string; role?: string },
    resourceType: ShareType,
    resourceId: string,
  ): Promise<boolean> {
    const bits = await deps.getEffectivePermissions({
      userId: user.id,
      role: user.role,
      resourceType,
      resourceId,
    });
    return hasBits(bits, PermissionBits.SHARE);
  }

  /** Validates the body and every server-side precondition shared by offers and direct grants. */
  async function resolveTarget(req: ServerRequest, res: Response): Promise<Target | null> {
    const user = req.user;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { resourceType, resourceId, recipientId, accessRoleId } = body;
    if (
      !user ||
      !isShareType(resourceType) ||
      !isObjectId(resourceId) ||
      !isObjectId(recipientId) ||
      typeof accessRoleId !== 'string'
    ) {
      fail(res, 400, 'INVALID_REQUEST');
      return null;
    }
    if (recipientId === user.id) {
      fail(res, 400, 'SELF_SHARE');
      return null;
    }
    const [exists, recipient, role] = await Promise.all([
      resourceExists(resourceType, resourceId),
      deps.findUser({ _id: recipientId }, '_id tenantId agentTriggerDeletionStartedAt'),
      deps.findRoleByIdentifier(accessRoleId),
    ]);
    if (!exists) {
      fail(res, 404, 'RESOURCE_NOT_FOUND');
      return null;
    }
    /** An account being deleted takes no new access: its deletion revokes what it already has. */
    if (
      !recipient ||
      (recipient.tenantId ?? null) !== (user.tenantId ?? null) ||
      recipient.agentTriggerDeletionStartedAt != null
    ) {
      fail(res, 403, 'RECIPIENT_NOT_ALLOWED');
      return null;
    }
    if (!role || role.resourceType !== resourceType || !GRANTABLE_BITS.has(role.permBits)) {
      fail(res, 400, 'INVALID_ROLE');
      return null;
    }
    /** Insight access stays an admin grant, as in the legacy permission update. */
    if (
      (role.permBits & PermissionBits.VIEW_INSIGHTS) !== 0 &&
      req.user?.role !== SystemRoles.ADMIN
    ) {
      fail(res, 403, 'INSIGHTS_ADMIN_ONLY');
      return null;
    }
    return { resourceType, resourceId, recipientId, role };
  }

  /** Tenant scope comes from the ShareOffer model's isolation plugin; callers check participation. */
  async function findOffer(req: ServerRequest, res: Response) {
    const offerId = (req.params as { id?: string }).id;
    const offer = isObjectId(offerId) ? await deps.offers.findShareOffer(offerId) : null;
    if (!offer) {
      fail(res, 404, 'NOT_FOUND');
      return null;
    }
    return offer;
  }

  const send: Handler = async (req, res) => {
    try {
      const target = await resolveTarget(req, res);
      if (!target || !req.user) return;
      if (!(await canShare(req.user, target.resourceType, target.resourceId))) {
        return fail(res, 403, 'FORBIDDEN');
      }
      const input = {
        resourceType: target.resourceType,
        resourceId: target.resourceId,
        senderId: req.user.id,
        recipientId: target.recipientId,
        requestedRoleId: String(target.role._id),
      };
      let replacedOfferId: string | undefined;
      for (let attempt = 0; attempt < 3; attempt++) {
        const created = await deps.offers.createShareOffer(input);
        if (created.ok) {
          res.status(201).json({ offerId: created.offerId, status: 'pending', replacedOfferId });
          return;
        }
        const existing = await deps.offers.findActiveShareOffer(input);
        if (!existing) continue;
        if (existing.requestedRoleId === input.requestedRoleId) {
          res.status(200).json({
            offerId: existing.id,
            status: existing.status,
            version: existing.version,
          });
          return;
        }
        /**
         * A different role is a new consent. An undecided offer is re-asked in place, so two
         * concurrent senders converge on one live offer instead of revoking each other's; an
         * accepted one is ended and offered again.
         */
        if (existing.status === 'pending' || existing.status === 'deferred') {
          const version = await deps.offers.changeShareOfferRole({
            offerId: existing.id,
            version: existing.version,
            requestedRoleId: input.requestedRoleId,
            senderId: input.senderId,
          });
          if (version === null) continue;
          res.status(200).json({ offerId: existing.id, status: 'pending', version });
          return;
        }
        const revoked = await deps.offers.revokeShareOffer({
          offerId: existing.id,
          version: existing.version,
        });
        if (revoked.ok) replacedOfferId = existing.id;
      }
      fail(res, 409, 'CONFLICT');
    } catch (error) {
      deps.logger.error('[shareOffers] send failed', error);
      fail(res, 500, 'SHARE_OFFER_FAILED');
    }
  };

  const inbox: Handler = async (req, res) => {
    try {
      if (!req.user) return fail(res, 401, 'UNAUTHORIZED');
      const rawCursor = (req.query as { cursor?: unknown } | undefined)?.cursor;
      const before = rawCursor === undefined ? undefined : parseCursor(rawCursor);
      if (before === null) return fail(res, 400, 'INVALID_REQUEST');
      const page = await deps.offers.listShareOfferInbox({
        recipientId: req.user.id,
        limit: INBOX_LIMIT + 1,
        before,
      });
      const offers = page.slice(0, INBOX_LIMIT);
      const nextCursor =
        page.length > INBOX_LIMIT ? encodeCursor(offers[offers.length - 1]) : undefined;
      res.status(200).json({ offers: await describeOffers(offers), nextCursor });
    } catch (error) {
      deps.logger.error('[shareOffers] inbox failed', error);
      fail(res, 500, 'SHARE_OFFER_FAILED');
    }
  };

  const accept: Handler = async (req, res) => {
    try {
      const offer = await findOffer(req, res);
      if (!offer || !req.user) return;
      if (offer.recipientId !== req.user.id) return fail(res, 404, 'NOT_FOUND');
      const version = parseVersion((req.body as { version?: unknown } | undefined)?.version);
      if (version === null) return fail(res, 400, 'INVALID_REQUEST');
      /**
       * The role and sender checked below are the ones read at this version; accepting another
       * version would grant a role the recipient never saw. A retry of a completed accept reads
       * the next version, which only the accept itself can have written.
       */
      const retried = offer.status === 'accepted' && offer.version === version + 1;
      if (offer.version !== version && !retried) return fail(res, 409, 'CONFLICT');
      const [role, sender, exists] = await Promise.all([
        deps.findRoleById(offer.requestedRoleId),
        deps.findUser({ _id: offer.senderId }, '_id role tenantId'),
        resourceExists(offer.resourceType, offer.resourceId),
      ]);
      if (!exists) return fail(res, 404, 'RESOURCE_NOT_FOUND');
      if (!role || role.resourceType !== offer.resourceType || !GRANTABLE_BITS.has(role.permBits)) {
        return fail(res, 409, 'INVALID_ROLE');
      }
      const senderAllowed =
        sender != null &&
        (sender.tenantId ?? null) === (req.user.tenantId ?? null) &&
        (await canShare(
          { id: String(sender._id), role: sender.role },
          offer.resourceType,
          offer.resourceId,
        ));
      if (!senderAllowed) return fail(res, 409, 'SENDER_NOT_AUTHORIZED');
      const result = await deps.offers.acceptShareOffer({
        offerId: offer.id,
        recipientId: req.user.id,
        version,
        permBits: role.permBits as 1 | 3 | 19,
      });
      if (!result.ok) return fail(res, decisionStatus(result.error.code), result.error.code);
      res.status(200).json({ status: result.status, version: version + 1 });
    } catch (error) {
      deps.logger.error('[shareOffers] accept failed', error);
      fail(res, 500, 'SHARE_OFFER_FAILED');
    }
  };

  function decide(decision: 'declined' | 'deferred'): Handler {
    return async (req, res) => {
      try {
        const offer = await findOffer(req, res);
        if (!offer || !req.user) return;
        if (offer.recipientId !== req.user.id) return fail(res, 404, 'NOT_FOUND');
        const body = (req.body ?? {}) as { version?: unknown; remindAt?: unknown };
        const version = parseVersion(body.version);
        const remindAt = typeof body.remindAt === 'string' ? new Date(body.remindAt) : undefined;
        if (
          version === null ||
          (decision === 'deferred' &&
            (!remindAt || !Number.isFinite(remindAt.getTime()) || remindAt.getTime() <= Date.now()))
        ) {
          return fail(res, 400, 'INVALID_REQUEST');
        }
        const result = await deps.offers.decideShareOffer({
          offerId: offer.id,
          recipientId: req.user.id,
          version,
          decision,
          ...(decision === 'deferred' ? { remindAt } : {}),
        });
        if (!result.ok) return fail(res, decisionStatus(result.error.code), result.error.code);
        res.status(200).json({ status: result.status, version: version + 1 });
      } catch (error) {
        deps.logger.error(`[shareOffers] ${decision} failed`, error);
        fail(res, 500, 'SHARE_OFFER_FAILED');
      }
    };
  }

  /** The recipient may leave, and the sender, an admin, or any sharer of the resource may revoke. */
  const revoke: Handler = async (req, res) => {
    try {
      const offer = await findOffer(req, res);
      if (!offer || !req.user) return;
      /** Authorize before parsing so a non-participant cannot tell a real offer from a bad id. */
      const allowed =
        offer.recipientId === req.user.id ||
        offer.senderId === req.user.id ||
        req.user.role === SystemRoles.ADMIN ||
        (await canShare(req.user, offer.resourceType, offer.resourceId));
      if (!allowed) return fail(res, 404, 'NOT_FOUND');
      const version = parseVersion(
        (req.body as { version?: unknown } | undefined)?.version ??
          (req.query as { version?: unknown } | undefined)?.version,
      );
      if (version === null) return fail(res, 400, 'INVALID_REQUEST');
      const result = await deps.offers.revokeShareOffer({ offerId: offer.id, version });
      if (!result.ok) return fail(res, decisionStatus(result.error.code), result.error.code);
      res.status(200).json({ status: result.status, version: version + 1 });
    } catch (error) {
      deps.logger.error('[shareOffers] revoke failed', error);
      fail(res, 500, 'SHARE_OFFER_FAILED');
    }
  };

  /**
   * Grants without consent. The audit entry is written first, as intent, and nothing is granted
   * when it cannot be stored; a grant that then fails is withdrawn and recorded as a failure, so
   * no direct grant can exist without an entry, even if the process dies mid-way.
   */
  const adminDirect: Handler = async (req, res) => {
    // Set from the beforeGrant callback, so the type assertion keeps it from narrowing.
    let phase = 'validating' as 'validating' | 'auditing' | 'granting';
    let recordOutcome: ((outcome: 'failure' | 'unknown') => Promise<void>) | undefined;
    try {
      if (!req.user || req.user.role !== SystemRoles.ADMIN) return fail(res, 403, 'FORBIDDEN');
      const target = await resolveTarget(req, res);
      if (!target) return;
      const user = req.user;
      const permBits = target.role.permBits as 1 | 3 | 19;
      /** `unknown` marks a grant that failed and could not be withdrawn: it may be live. */
      const audit = (offerId: string, outcome: 'pending' | 'success' | 'failure' | 'unknown') =>
        deps.recordAuditEntry(
          {
            action: 'permission.share_admin_direct',
            outcome,
            severity: outcome === 'unknown' ? 'critical' : 'warning',
            actor: {
              type: 'user',
              id: user.id,
              name: user.name || user.username || user.email || user.id,
            },
            target: { type: target.resourceType, id: target.resourceId },
            metadata: {
              principalType: PrincipalType.USER,
              principalId: target.recipientId,
              offerId,
              accessRoleId: target.role.accessRoleId,
              permBits,
              ...(outcome === 'unknown' ? { reason: 'ROLLBACK_FAILED' } : {}),
            },
            context: buildAuditContext(req),
            tenantId: user.tenantId,
            idempotencyKey: `${offerId}:${outcome}`,
          },
          { failClosed: outcome === 'pending' },
        );
      const created = await deps.offers.createAdminDirectShareOffer({
        resourceType: target.resourceType,
        resourceId: target.resourceId,
        senderId: user.id,
        recipientId: target.recipientId,
        requestedRoleId: String(target.role._id),
        permBits,
        beforeGrant: async (offerId) => {
          phase = 'auditing';
          await audit(offerId, 'pending');
          phase = 'granting';
          recordOutcome = async (outcome) => {
            await audit(offerId, outcome);
          };
        },
      });
      if (!created.ok) {
        await recordOutcome?.('failure');
        return fail(res, 409, created.error.code);
      }
      /** The grant is live and its pending entry stored; a lost confirmation must not undo it. */
      await audit(created.offerId, 'success').catch((error: unknown) =>
        deps.logger.error('[shareOffers] admin-direct confirmation entry failed', error),
      );
      res.status(201).json({ offerId: created.offerId, status: 'admin_direct' });
    } catch (error) {
      if (phase === 'auditing') {
        deps.logger.error('[shareOffers] admin-direct audit failed', error);
        return fail(res, 503, 'AUDIT_UNAVAILABLE');
      }
      if (error instanceof ShareOfferRollbackError) {
        deps.logger.error('[shareOffers] admin-direct grant failed and was not withdrawn', error);
        await recordOutcome?.('unknown').catch((auditError: unknown) =>
          deps.logger.error('[shareOffers] admin-direct rollback entry failed', auditError),
        );
        return fail(res, 500, 'SHARE_OFFER_ROLLBACK_FAILED');
      }
      deps.logger.error('[shareOffers] admin-direct failed', error);
      await recordOutcome?.('failure').catch(() => undefined);
      fail(res, 500, 'SHARE_OFFER_FAILED');
    }
  };

  return {
    send,
    inbox,
    accept,
    decline: decide('declined'),
    defer: decide('deferred'),
    revoke,
    adminDirect,
  };
}

type PermissionPrincipal = {
  type: string;
  id?: unknown;
  shareOfferId?: string;
  shareOfferVersion?: number;
  shareOfferStatus?: 'pending' | 'deferred';
  [key: string]: unknown;
};

export type ShareGrantPrincipalDeps = {
  listResourceShareGrants: ShareOfferMethods['listResourceShareGrants'];
  listResourcePendingShareOffers: ShareOfferMethods['listResourcePendingShareOffers'];
  findRoleById: (roleId: string) => Promise<RoleRecord | null>;
  findUsers: (filter: { _id: { $in: string[] } }, fields: string) => Promise<UserRecord[]>;
  findRoleByPermissions: (resourceType: string, permBits: number) => Promise<RoleRecord | null>;
};

/**
 * Lists offer recipients beside ACL principals in the sharing dialog while offers are enabled:
 * recipients with live access, and recipients of an offer still waiting for them, marked with
 * `shareOfferStatus` so sharers can see and cancel it.
 */
export async function appendShareGrantPrincipals(
  deps: ShareGrantPrincipalDeps,
  input: {
    enabled: boolean;
    resourceType: string;
    resourceId: string;
    tenantId?: string;
    principals: PermissionPrincipal[];
  },
): Promise<PermissionPrincipal[]> {
  const offerType =
    input.resourceType === ResourceType.REMOTE_AGENT ? ResourceType.AGENT : input.resourceType;
  if (!input.enabled || !isShareType(offerType) || !isObjectId(input.resourceId)) {
    return input.principals;
  }
  const ref = { resourceType: offerType, resourceId: input.resourceId };
  const [grants, pending] = await Promise.all([
    /** A remote agent is shared by an agent offer, but only its remoteAgent grant gives access. */
    deps.listResourceShareGrants({
      ...ref,
      grantType: input.resourceType === ResourceType.REMOTE_AGENT ? 'remoteAgent' : offerType,
    }),
    deps.listResourcePendingShareOffers(ref),
  ]);
  if (grants.length === 0 && pending.length === 0) return input.principals;
  /** A pending offer names the role it asks for; its bits pick the role shown for this type. */
  const requested = await Promise.all(
    [...new Set(pending.map((offer) => offer.requestedRoleId))].map(
      async (roleId) => [roleId, (await deps.findRoleById(roleId))?.permBits] as const,
    ),
  );
  const requestedBits = new Map(requested);
  const entries = [
    ...grants.map((grant) => ({ ...grant, status: undefined })),
    ...pending.flatMap((offer) => {
      const permBits = requestedBits.get(offer.requestedRoleId);
      return permBits == null ? [] : [{ ...offer, permBits }];
    }),
  ];
  const bits = [...new Set(entries.map((entry) => entry.permBits))];
  const [users, roles] = await Promise.all([
    deps.findUsers(
      { _id: { $in: entries.map((entry) => entry.recipientId) } },
      '_id name username email avatar idOnTheSource tenantId',
    ),
    Promise.all(bits.map((permBits) => deps.findRoleByPermissions(input.resourceType, permBits))),
  ]);
  const scoped = input.tenantId != null && input.tenantId !== SYSTEM_TENANT_ID;
  const userById = new Map(users.map((user) => [String(user._id), user]));
  const roleByBits = new Map(bits.map((permBits, index) => [permBits, roles[index]]));
  const principals = [...input.principals];
  for (const entry of entries) {
    const user = userById.get(entry.recipientId);
    const role = roleByBits.get(entry.permBits);
    if (!user || !role || (scoped && user.tenantId !== input.tenantId)) continue;
    const existing = principals.find(
      (principal) =>
        principal.type === PrincipalType.USER && String(principal.id) === entry.recipientId,
    );
    if (existing) {
      /** Someone already listed keeps that row; only live offer access is attached to it. */
      if (entry.status == null) {
        existing.shareOfferId = entry.offerId;
        existing.shareOfferVersion = entry.version;
      }
      continue;
    }
    principals.push({
      type: PrincipalType.USER,
      id: entry.recipientId,
      name: user.name || user.username,
      email: user.email,
      avatar: user.avatar,
      source: 'local',
      idOnTheSource: user.idOnTheSource || entry.recipientId,
      accessRoleId: role.accessRoleId,
      shareOfferId: entry.offerId,
      shareOfferVersion: entry.version,
      ...(entry.status != null ? { shareOfferStatus: entry.status } : {}),
    });
  }
  return principals;
}
