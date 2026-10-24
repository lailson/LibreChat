import { logger, isValidObjectIdString } from '@librechat/data-schemas';
import type {
  AdminBalanceAdjustmentErrorCode,
  AdminBalanceAdjustmentResult,
  AdminBalanceAdjustmentInput,
  AdminBalanceAdjustmentGate,
  AdminBalanceRejectCode,
  AdminBalancePrincipal,
  AdminBalanceReceipt,
  AdminBalanceActor,
  AppConfig,
  IUser,
} from '@librechat/data-schemas';
import type { FilterQuery } from 'mongoose';
import type { Response } from 'express';
import type { GetAppConfigOptions } from '~/app/service';
import type { ServerRequest } from '~/types/http';
import { getBalanceConfig } from '~/app/config';

/** Ceiling for one adjustment: 100,000,000 credits = US$ 100. Overridable per deployment. */
export const DEFAULT_BALANCE_ADJUST_MAX_CREDITS = 100_000_000;
const CAPABILITIES_VERSION = 1;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REASON_MIN = 5;
const REASON_MAX = 300;
const EMAIL_MAX = 320;
const ACTOR_FIELD_MAX = 200;
const LIST_LIMIT_DEFAULT = 100;
const LIST_LIMIT_MAX = 500;

const ERROR_STATUS: Record<AdminBalanceAdjustmentErrorCode, number> = {
  DELTA_ABOVE_CEILING: 400,
  USER_NOT_FOUND: 404,
  BALANCE_DISABLED: 409,
  OPERATION_CONFLICT: 409,
  BALANCE_NOT_INITIALIZED: 409,
  MULTIPLE_BALANCES: 409,
  OUTCOME_UNKNOWN: 503,
  SERVICE_UNAVAILABLE: 503,
  INVALID_REQUEST: 400,
};

const ERROR_MESSAGE: Record<AdminBalanceAdjustmentErrorCode, string> = {
  DELTA_ABOVE_CEILING: '|deltaCredits| is above this deployment ceiling (see GET /capabilities)',
  USER_NOT_FOUND: 'User not found',
  BALANCE_DISABLED: 'Balance is disabled on this deployment',
  OPERATION_CONFLICT: 'operationId already used with a different user, delta or reason',
  BALANCE_NOT_INITIALIZED: 'User has no initialized balance',
  MULTIPLE_BALANCES: 'User has more than one balance document; merge them by hand before adjusting',
  OUTCOME_UNKNOWN:
    'The operation is recorded but not decided yet; repeat the same request with the same operationId',
  SERVICE_UNAVAILABLE:
    'This request recorded nothing (a dependency failed); repeat it with the SAME operationId, never a new one',
  INVALID_REQUEST: 'The request failed validation; nothing was recorded',
};

/** Final rejections recorded on the operation; a new adjustment needs a new operationId. */
const REJECT_MESSAGE: Record<AdminBalanceRejectCode, string> = {
  INSUFFICIENT_BALANCE: 'Debit exceeds the balance; nothing was debited',
  BALANCE_INVALID:
    'The balance is not a usable number for this delta (missing, NaN or beyond the safe-integer range); nothing was changed',
  MARKER_LIMIT:
    'This balance reached the maximum number of admin adjustments; nothing was changed. Contact support',
};

/** Seconds the client waits before repeating the same request when the outcome is still open. */
const RETRY_AFTER_SECONDS = 2;

export interface AdminBalanceAdjustmentsDeps {
  getAppConfig: (options?: GetAppConfigOptions) => Promise<AppConfig>;
  findUser: (
    searchCriteria: FilterQuery<IUser>,
    fieldsToSelect?: string | string[] | null,
  ) => Promise<IUser | null>;
  applyAdminBalanceAdjustment: (
    input: AdminBalanceAdjustmentInput,
    gate: AdminBalanceAdjustmentGate,
  ) => Promise<AdminBalanceAdjustmentResult>;
  getAdminBalanceAdjustment: (operationId: string) => Promise<AdminBalanceReceipt | null>;
  listAppliedAdminBalanceAdjustments: (query: {
    requestedById: string;
    decidedSince: Date;
    limit: number;
  }) => Promise<AdminBalanceReceipt[]>;
  /** Defaults to `BALANCE_ADJUST_MAX_CREDITS`, then `DEFAULT_BALANCE_ADJUST_MAX_CREDITS`. */
  maxDeltaCredits?: number;
}

interface AdjustmentRequest {
  operationId: string;
  target: { userId: string } | { email: string };
  deltaCredits: number;
  reason: string;
  onBehalfOf?: AdminBalanceActor;
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

type RawBody = Partial<
  Record<'operationId' | 'userId' | 'email' | 'deltaCredits' | 'reason' | 'actor', unknown>
>;
type RawActor = Partial<Record<'id' | 'email' | 'name', unknown>>;

export function resolveMaxDeltaCredits(raw: string | undefined): number {
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : DEFAULT_BALANCE_ADJUST_MAX_CREDITS;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalText(value: unknown, max: number): Parsed<string | undefined> {
  if (value == null) {
    return { ok: true, value: undefined };
  }
  if (typeof value !== 'string' || value.trim().length > max) {
    return { ok: false, error: `must be a string of at most ${max} characters` };
  }
  return { ok: true, value: value.trim() || undefined };
}

function parseEmail(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const email = value.trim();
  return email.length > 0 && email.length <= EMAIL_MAX && email.includes('@') ? email : null;
}

/** `actor` is informative (who the caller acts for); the audited actor is the caller itself. */
function parseActor(value: unknown): Parsed<AdminBalanceActor | undefined> {
  if (value == null) {
    return { ok: true, value: undefined };
  }
  if (!isRecord(value)) {
    return { ok: false, error: 'actor must be an object' };
  }
  const raw = value as RawActor;
  const email = parseEmail(raw.email);
  if (!email) {
    return { ok: false, error: 'actor.email is required' };
  }
  const id = optionalText(raw.id, ACTOR_FIELD_MAX);
  const name = optionalText(raw.name, ACTOR_FIELD_MAX);
  if (!id.ok) {
    return { ok: false, error: `actor.id ${id.error}` };
  }
  if (!name.ok) {
    return { ok: false, error: `actor.name ${name.error}` };
  }
  return {
    ok: true,
    value: {
      ...(id.value ? { id: id.value } : {}),
      email,
      ...(name.value ? { name: name.value } : {}),
    },
  };
}

function parseTarget(raw: RawBody): Parsed<AdjustmentRequest['target']> {
  const hasUserId = raw.userId != null;
  const hasEmail = raw.email != null;
  if (hasUserId === hasEmail) {
    return { ok: false, error: 'Provide exactly one of userId or email' };
  }
  if (hasUserId) {
    return typeof raw.userId === 'string' && isValidObjectIdString(raw.userId)
      ? { ok: true, value: { userId: raw.userId.toLowerCase() } }
      : { ok: false, error: 'userId must be an ObjectId' };
  }
  const email = parseEmail(raw.email);
  return email ? { ok: true, value: { email } } : { ok: false, error: 'email is invalid' };
}

/**
 * Shape only. The ceiling is deployment state, so it is checked apart and only for a new
 * operation (`exceedsCeiling`).
 */
export function parseAdjustmentRequest(body: unknown): Parsed<AdjustmentRequest> {
  if (!isRecord(body)) {
    return { ok: false, error: 'Body must be a JSON object' };
  }
  const raw = body as RawBody;
  if (typeof raw.operationId !== 'string' || !UUID_RE.test(raw.operationId)) {
    return { ok: false, error: 'operationId must be a UUID' };
  }
  const target = parseTarget(raw);
  if (!target.ok) {
    return target;
  }
  const delta = raw.deltaCredits;
  if (typeof delta !== 'number' || !Number.isSafeInteger(delta) || delta === 0) {
    return { ok: false, error: 'deltaCredits must be a non-zero safe integer' };
  }
  const reason = typeof raw.reason === 'string' ? raw.reason.trim() : '';
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) {
    return {
      ok: false,
      error: `reason must have ${REASON_MIN} to ${REASON_MAX} characters`,
    };
  }
  const actor = parseActor(raw.actor);
  if (!actor.ok) {
    return actor;
  }
  return {
    ok: true,
    value: {
      operationId: raw.operationId.toLowerCase(),
      target: target.value,
      deltaCredits: delta,
      reason,
      ...(actor.value ? { onBehalfOf: actor.value } : {}),
    },
  };
}

/** `?decidedSince=<ISO date>&limit=<1..500>` of the listing. */
export function parseListQuery(query: unknown): Parsed<{ decidedSince: Date; limit: number }> {
  const raw = (isRecord(query) ? query : {}) as Partial<Record<'decidedSince' | 'limit', unknown>>;
  const since = typeof raw.decidedSince === 'string' ? new Date(raw.decidedSince) : null;
  if (!since || Number.isNaN(since.getTime())) {
    return { ok: false, error: 'decidedSince must be an ISO date' };
  }
  if (raw.limit == null) {
    return { ok: true, value: { decidedSince: since, limit: LIST_LIMIT_DEFAULT } };
  }
  const limit = typeof raw.limit === 'string' && /^\d+$/.test(raw.limit) ? Number(raw.limit) : 0;
  if (limit < 1 || limit > LIST_LIMIT_MAX) {
    return { ok: false, error: `limit must be an integer from 1 to ${LIST_LIMIT_MAX}` };
  }
  return { ok: true, value: { decidedSince: since, limit } };
}

export function exceedsCeiling(deltaCredits: number, maxDeltaCredits: number): boolean {
  return Math.abs(deltaCredits) > maxDeltaCredits;
}

/** "Debit exceeds the available balance (balance X, reserved Y)": the numbers at the decision. */
function insufficientMessage(receipt: AdminBalanceReceipt): string {
  const balance = receipt.balanceBefore ?? 'unknown';
  const reserved = receipt.balanceReserved ?? 'unknown';
  return `Debit exceeds the available balance (balance ${balance}, reserved ${reserved}); nothing was debited`;
}

function retryLater(
  res: Response,
  body: Record<string, unknown>,
  code: 'OUTCOME_UNKNOWN' | 'SERVICE_UNAVAILABLE' = 'OUTCOME_UNKNOWN',
): Response {
  return res
    .status(503)
    .set('Retry-After', String(RETRY_AFTER_SECONDS))
    .json({ code, error: ERROR_MESSAGE[code], ...body });
}

/** The contract is described in docs/admin-balance-operation-design.md, "How the client uses it". */
function sendResult(res: Response, result: AdminBalanceAdjustmentResult): Response {
  if (!result.ok) {
    if (result.code === 'OUTCOME_UNKNOWN' || result.code === 'SERVICE_UNAVAILABLE') {
      return retryLater(res, {}, result.code);
    }
    return res.status(ERROR_STATUS[result.code]).json({
      code: result.code,
      error: ERROR_MESSAGE[result.code],
      ...(result.field ? { field: result.field } : {}),
    });
  }
  const { receipt, replayed } = result;
  const body = { ...receipt, replayed };
  if (receipt.state === 'pending') {
    return retryLater(res, body);
  }
  if (receipt.state === 'applied') {
    return res.status(replayed ? 200 : 201).json(body);
  }
  if (receipt.state === 'void') {
    return res.status(409).json({
      code: 'OPERATION_VOID',
      error:
        'The balance this operation targeted was deleted; whether it was applied is unknown and moot',
      ...body,
    });
  }
  /**
   * A rejection is final, so its replay answers the same status as the first response. A
   * `BALANCE_INVALID` with a readable `balanceBefore` was caused by the reservations, not the
   * balance, and says so.
   */
  const code = receipt.rejectCode ?? 'BALANCE_INVALID';
  if (code === 'INSUFFICIENT_BALANCE') {
    return res.status(422).json({
      code,
      error: insufficientMessage(receipt),
      ...body,
      tokenCredits: receipt.balanceBefore,
      reservedCredits: receipt.balanceReserved,
      available: receipt.balanceAvailable,
    });
  }
  if (code === 'BALANCE_INVALID' && receipt.balanceBefore != null) {
    return res.status(409).json({
      code,
      error: `The reserved credits on this balance cannot be trusted (not a usable number, or below the reservations in flight; balance ${receipt.balanceBefore}); nothing was changed`,
      field: 'reservedCredits',
      ...body,
      tokenCredits: receipt.balanceBefore,
      reservedCredits: receipt.balanceReserved,
    });
  }
  return res.status(409).json({ code, error: REJECT_MESSAGE[code], ...body });
}

function callerOf(req: ServerRequest): AdminBalancePrincipal | null {
  const user = req.user;
  const id = user?._id?.toString() ?? user?.id;
  if (!user || !id) {
    return null;
  }
  return {
    id,
    ...(user.email ? { email: user.email } : {}),
    ...(user.name ? { name: user.name } : {}),
  };
}

/**
 * Exactly-once credit/debit of a user's balance for the admin panel. Network errors, timeouts
 * and 5xx are "uncertain": the caller reads `GET /:operationId` and, while it is `pending`,
 * repeats the POST with the same body. 4xx answers are final.
 */
export function createAdminBalanceAdjustmentsHandlers(deps: AdminBalanceAdjustmentsDeps): {
  getCapabilities: (req: ServerRequest, res: Response) => Promise<Response>;
  createAdjustment: (req: ServerRequest, res: Response) => Promise<Response>;
  getAdjustment: (req: ServerRequest, res: Response) => Promise<Response>;
  listAdjustments: (req: ServerRequest, res: Response) => Promise<Response>;
} {
  const {
    getAppConfig,
    findUser,
    applyAdminBalanceAdjustment,
    getAdminBalanceAdjustment,
    listAppliedAdminBalanceAdjustments,
  } = deps;
  const maxDeltaCredits =
    deps.maxDeltaCredits ?? resolveMaxDeltaCredits(process.env.BALANCE_ADJUST_MAX_CREDITS);

  async function isBalanceEnabled(req: ServerRequest): Promise<boolean> {
    const appConfig = await getAppConfig({ tenantId: req.user?.tenantId });
    return getBalanceConfig(appConfig)?.enabled === true;
  }

  async function getCapabilities(req: ServerRequest, res: Response) {
    try {
      return res.status(200).json({
        version: CAPABILITIES_VERSION,
        balanceEnabled: await isBalanceEnabled(req),
        maxDeltaCredits,
      });
    } catch (error) {
      logger.error('[adminBalanceAdjustments] capabilities error:', error);
      return res.status(500).json({ error: 'Failed to read balance configuration' });
    }
  }

  async function createAdjustment(req: ServerRequest, res: Response) {
    const parsed = parseAdjustmentRequest(req.body as unknown);
    if (!parsed.ok) {
      return res.status(400).json({ code: 'INVALID_REQUEST', error: parsed.error });
    }
    const request = parsed.value;
    const requestedBy = callerOf(req);
    if (!requestedBy) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    /** Deployment state, consulted by the data layer only before an operation's FIRST decision:
     * an operation that already has one answers from itself. */
    const gate: AdminBalanceAdjustmentGate = {
      resolveUser: async (target) => {
        const criteria = 'userId' in target ? { _id: target.userId } : { email: target.email };
        const user = await findUser(criteria, '_id email');
        return user?._id ? { id: user._id.toString(), email: user.email } : null;
      },
      checkFirstDecision: async () => {
        if (exceedsCeiling(request.deltaCredits, maxDeltaCredits)) {
          return 'DELTA_ABOVE_CEILING';
        }
        return (await isBalanceEnabled(req)) ? null : 'BALANCE_DISABLED';
      },
    };
    try {
      const result = await applyAdminBalanceAdjustment(
        {
          operationId: request.operationId,
          target: request.target,
          deltaCredits: request.deltaCredits,
          reason: request.reason,
          requestedBy,
          onBehalfOf: request.onBehalfOf,
        },
        gate,
      );
      return sendResult(res, result);
    } catch (error) {
      /** The data layer classifies its own failures; anything escaping it is treated as
       * possibly recorded. */
      logger.error('[adminBalanceAdjustments] adjustment error:', error);
      return retryLater(res, {});
    }
  }

  async function getAdjustment(req: ServerRequest, res: Response) {
    const { operationId } = req.params as { operationId?: string };
    if (typeof operationId !== 'string' || !UUID_RE.test(operationId)) {
      return res.status(400).json({ code: 'INVALID_REQUEST', error: 'operationId must be a UUID' });
    }
    try {
      const receipt = await getAdminBalanceAdjustment(operationId.toLowerCase());
      if (!receipt) {
        return res.status(404).json({ code: 'OPERATION_NOT_FOUND', error: 'Operation not found' });
      }
      return res.status(200).json(receipt);
    } catch (error) {
      logger.error('[adminBalanceAdjustments] read error:', error);
      return res.status(500).json({ error: 'Failed to read the operation' });
    }
  }

  /**
   * The caller's own applied operations, so a client can find the ones its audit trail missed
   * (a credit confirmed whose audit write failed). Scoped to the caller and to its tenant.
   */
  async function listAdjustments(req: ServerRequest, res: Response) {
    const parsed = parseListQuery(req.query);
    if (!parsed.ok) {
      return res.status(400).json({ code: 'INVALID_REQUEST', error: parsed.error });
    }
    const caller = callerOf(req);
    if (!caller) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    try {
      const operations = await listAppliedAdminBalanceAdjustments({
        requestedById: caller.id,
        ...parsed.value,
      });
      return res.status(200).json({ operations, limit: parsed.value.limit });
    } catch (error) {
      logger.error('[adminBalanceAdjustments] list error:', error);
      return res.status(500).json({ error: 'Failed to list the operations' });
    }
  }

  return { getCapabilities, createAdjustment, getAdjustment, listAdjustments };
}
