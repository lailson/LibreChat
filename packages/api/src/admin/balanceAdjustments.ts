import { logger, isValidObjectIdString } from '@librechat/data-schemas';
import type {
  AdminBalanceAdjustmentErrorCode,
  AdminBalanceAdjustmentResult,
  AdminBalanceAdjustmentInput,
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

const ERROR_STATUS: Record<AdminBalanceAdjustmentErrorCode, number> = {
  OPERATION_CONFLICT: 409,
  BALANCE_NOT_INITIALIZED: 409,
  OUTCOME_UNKNOWN: 503,
  PENDING_OPERATIONS_UNRESOLVED: 503,
};

const ERROR_MESSAGE: Record<AdminBalanceAdjustmentErrorCode, string> = {
  OPERATION_CONFLICT: 'operationId already used with a different user, delta or reason',
  BALANCE_NOT_INITIALIZED: 'User has no initialized balance',
  OUTCOME_UNKNOWN: 'Outcome unknown: read the operation and repeat the same request if pending',
  PENDING_OPERATIONS_UNRESOLVED:
    'An earlier operation for this user could not be finalized; retry the same request',
};

export interface AdminBalanceAdjustmentsDeps {
  getAppConfig: (options?: GetAppConfigOptions) => Promise<AppConfig>;
  findUser: (
    searchCriteria: FilterQuery<IUser>,
    fieldsToSelect?: string | string[] | null,
  ) => Promise<IUser | null>;
  applyAdminBalanceAdjustment: (
    input: AdminBalanceAdjustmentInput,
  ) => Promise<AdminBalanceAdjustmentResult>;
  getAdminBalanceAdjustment: (operationId: string) => Promise<AdminBalanceReceipt | null>;
  /** Defaults to `BALANCE_ADJUST_MAX_CREDITS`, then `DEFAULT_BALANCE_ADJUST_MAX_CREDITS`. */
  maxDeltaCredits?: number;
}

interface AdjustmentRequest {
  operationId: string;
  target: { userId: string } | { email: string };
  deltaCredits: number;
  reason: string;
  actor: AdminBalanceActor;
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

function parseActor(value: unknown): Parsed<AdminBalanceActor> {
  if (!isRecord(value)) {
    return { ok: false, error: 'actor is required' };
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
      ? { ok: true, value: { userId: raw.userId } }
      : { ok: false, error: 'userId must be an ObjectId' };
  }
  const email = parseEmail(raw.email);
  return email ? { ok: true, value: { email } } : { ok: false, error: 'email is invalid' };
}

export function parseAdjustmentRequest(
  body: unknown,
  maxDeltaCredits: number,
): Parsed<AdjustmentRequest> {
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
  if (
    typeof delta !== 'number' ||
    !Number.isSafeInteger(delta) ||
    delta === 0 ||
    Math.abs(delta) > maxDeltaCredits
  ) {
    return {
      ok: false,
      error: `deltaCredits must be a non-zero integer with absolute value up to ${maxDeltaCredits}`,
    };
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
      actor: actor.value,
    },
  };
}

function sendResult(res: Response, result: AdminBalanceAdjustmentResult): Response {
  if (!result.ok) {
    return res
      .status(ERROR_STATUS[result.code])
      .json({ code: result.code, error: ERROR_MESSAGE[result.code] });
  }
  const { receipt, replayed } = result;
  const body = { ...receipt, replayed };
  if (receipt.state === 'pending') {
    return res
      .status(503)
      .json({ code: 'OUTCOME_UNKNOWN', error: ERROR_MESSAGE.OUTCOME_UNKNOWN, ...body });
  }
  if (replayed) {
    return res.status(200).json(body);
  }
  if (receipt.state === 'applied') {
    return res.status(201).json(body);
  }
  if (receipt.rejectCode === 'INSUFFICIENT_BALANCE') {
    const tokenCredits = receipt.balanceBefore;
    const available = receipt.available;
    return res.status(422).json({
      code: 'INSUFFICIENT_BALANCE',
      error: 'Debit exceeds the available balance; nothing was debited',
      ...body,
      available,
      reserved: tokenCredits != null && available != null ? tokenCredits - available : null,
      tokenCredits,
    });
  }
  return res.status(409).json({
    code: 'BALANCE_NOT_INITIALIZED',
    error: ERROR_MESSAGE.BALANCE_NOT_INITIALIZED,
    ...body,
  });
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
} {
  const { getAppConfig, findUser, applyAdminBalanceAdjustment, getAdminBalanceAdjustment } = deps;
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
    const parsed = parseAdjustmentRequest(req.body as unknown, maxDeltaCredits);
    if (!parsed.ok) {
      return res.status(400).json({ code: 'INVALID_REQUEST', error: parsed.error });
    }
    const request = parsed.value;
    try {
      if (!(await isBalanceEnabled(req))) {
        return res
          .status(409)
          .json({ code: 'BALANCE_DISABLED', error: 'Balance is disabled on this deployment' });
      }
      const criteria = 'userId' in request.target ? { _id: request.target.userId } : request.target;
      const user = await findUser(criteria, '_id email');
      if (!user?._id) {
        return res.status(404).json({ code: 'USER_NOT_FOUND', error: 'User not found' });
      }
      const result = await applyAdminBalanceAdjustment({
        operationId: request.operationId,
        userId: user._id.toString(),
        userEmail: user.email,
        deltaCredits: request.deltaCredits,
        reason: request.reason,
        actor: request.actor,
        requestedBy: req.user?._id?.toString() ?? req.user?.id,
      });
      return sendResult(res, result);
    } catch (error) {
      logger.error('[adminBalanceAdjustments] adjustment error:', error);
      return res
        .status(503)
        .json({ code: 'OUTCOME_UNKNOWN', error: ERROR_MESSAGE.OUTCOME_UNKNOWN });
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

  return { getCapabilities, createAdjustment, getAdjustment };
}
