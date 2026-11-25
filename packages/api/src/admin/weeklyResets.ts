import { logger, isValidObjectIdString } from '@librechat/data-schemas';
import { weekWindow, resolveWeeklyPolicy } from 'librechat-data-provider';
import type {
  RecordAuditEntryOptions,
  RecordAuditEntryInput,
  WeeklyResetErrorCode,
  WeeklyResetReceipt,
  WeeklyResetRequest,
  WeeklyResetResult,
  IAuditLog,
  AppConfig,
} from '@librechat/data-schemas';
import type { Response } from 'express';
import type { GetAppConfigOptions } from '~/app/service';
import type { ServerRequest } from '~/types/http';
import { getBalanceConfig } from '~/app/config';

const CAPABILITIES_VERSION = 1;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BARS: ReadonlySet<string> = new Set(['general', 'premium', 'both']);
const REASON_MIN = 5;
const REASON_MAX = 300;
const EMAIL_MAX = 320;
const RETRY_AFTER_SECONDS = 2;
export const WEEKLY_RESET_AUDIT_ACTION = 'balance.weekly_reset';

type ErrorCode = WeeklyResetErrorCode | 'INVALID_REQUEST' | 'OUTCOME_UNKNOWN';

const ERROR_STATUS: Record<ErrorCode, number> = {
  INVALID_REQUEST: 400,
  INVALID_BAR: 400,
  USER_NOT_FOUND: 404,
  WEEKLY_DISABLED: 409,
  OPERATION_CONFLICT: 409,
  RESET_LIMIT_REACHED: 409,
  WINDOW_MISMATCH: 409,
  OUTCOME_UNKNOWN: 503,
};

const ERROR_MESSAGE: Record<ErrorCode, string> = {
  INVALID_REQUEST: 'The request failed validation; nothing was recorded',
  INVALID_BAR: "bar must be 'general', 'premium' or 'both'",
  USER_NOT_FOUND: 'User not found',
  WEEKLY_DISABLED: 'Weekly limits are not enabled for this user',
  OPERATION_CONFLICT:
    'operationId was already used for this user with a different bar, reason, caller or window',
  RESET_LIMIT_REACHED: 'This user already received the maximum number of resets this week',
  WINDOW_MISMATCH:
    'The weekly window changed since expectedWindowStart; reload and decide again for the new week',
  OUTCOME_UNKNOWN:
    'The outcome is not confirmed; repeat the same request with the SAME operationId, never a new one',
};

export interface AdminWeeklyResetsDeps {
  getAppConfig: (options?: GetAppConfigOptions) => Promise<AppConfig>;
  resetWindow: (request: WeeklyResetRequest) => Promise<WeeklyResetResult>;
  getWeeklyReset: (query: {
    user: string;
    operationId: string;
  }) => Promise<WeeklyResetReceipt | null>;
  recordAuditEntry: (
    input: RecordAuditEntryInput,
    options?: RecordAuditEntryOptions,
  ) => Promise<IAuditLog | null>;
}

interface ResetRequest {
  operationId: string;
  userId: string;
  bar: WeeklyResetRequest['bar'];
  reason: string;
  expectedWindowStart?: Date;
  onBehalfOf?: string;
}

type Parsed<T> = { ok: true; value: T } | { ok: false; code: ErrorCode; error: string };

type RawBody = Partial<
  Record<'operationId' | 'userId' | 'bar' | 'reason' | 'expectedWindowStart' | 'actor', unknown>
>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(error: string): Parsed<never> {
  return { ok: false, code: 'INVALID_REQUEST', error };
}

/** `actor.email` is informative (the operator a panel acts for); the audited actor is the caller. */
function parseOnBehalfOf(value: unknown): Parsed<string | undefined> {
  if (value == null) {
    return { ok: true, value: undefined };
  }
  const email = isRecord(value) && typeof value.email === 'string' ? value.email.trim() : '';
  if (!email || email.length > EMAIL_MAX || !email.includes('@')) {
    return invalid('actor.email is required when actor is given');
  }
  return { ok: true, value: email };
}

function parseWindow(value: unknown): Parsed<Date | undefined> {
  if (value == null) {
    return { ok: true, value: undefined };
  }
  const date = typeof value === 'string' ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime())
    ? { ok: true, value: date }
    : invalid('expectedWindowStart must be an ISO date');
}

export function parseResetRequest(body: unknown): Parsed<ResetRequest> {
  if (!isRecord(body)) {
    return invalid('Body must be a JSON object');
  }
  const raw = body as RawBody;
  if (typeof raw.operationId !== 'string' || !UUID_RE.test(raw.operationId)) {
    return invalid('operationId must be a UUID');
  }
  if (typeof raw.userId !== 'string' || !isValidObjectIdString(raw.userId)) {
    return invalid('userId must be an ObjectId');
  }
  if (typeof raw.bar !== 'string' || !BARS.has(raw.bar)) {
    return { ok: false, code: 'INVALID_BAR', error: ERROR_MESSAGE.INVALID_BAR };
  }
  const reason = typeof raw.reason === 'string' ? raw.reason.trim() : '';
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) {
    return invalid(`reason must have ${REASON_MIN} to ${REASON_MAX} characters`);
  }
  const expectedWindowStart = parseWindow(raw.expectedWindowStart);
  if (!expectedWindowStart.ok) {
    return expectedWindowStart;
  }
  const onBehalfOf = parseOnBehalfOf(raw.actor);
  if (!onBehalfOf.ok) {
    return onBehalfOf;
  }
  return {
    ok: true,
    value: {
      operationId: raw.operationId.toLowerCase(),
      userId: raw.userId.toLowerCase(),
      bar: raw.bar as ResetRequest['bar'],
      reason,
      ...(expectedWindowStart.value ? { expectedWindowStart: expectedWindowStart.value } : {}),
      ...(onBehalfOf.value ? { onBehalfOf: onBehalfOf.value } : {}),
    },
  };
}

function sendError(res: Response, code: ErrorCode, error = ERROR_MESSAGE[code]): Response {
  if (code === 'OUTCOME_UNKNOWN') {
    res.set('Retry-After', String(RETRY_AFTER_SECONDS));
  }
  return res.status(ERROR_STATUS[code]).json({ code, error });
}

interface Caller {
  id: string;
  name: string;
  tenantId?: string;
}

function callerOf(req: ServerRequest): Caller | null {
  const user = req.user;
  const id = user?._id?.toString() ?? user?.id;
  if (!user || !id) {
    return null;
  }
  return { id, name: user.name ?? user.email ?? id, tenantId: user.tenantId };
}

/**
 * Fork: administrative reset of a user's weekly usage for the operations panel. It zeroes
 * `weekly.used` of the chosen bar(s) in the current window; it never creates credits. The
 * operationId is scoped per user, so one batch can reuse it across a group. Network errors and
 * 5xx are uncertain: repeat the same body with the same operationId, which answers the original
 * receipt instead of resetting again. 4xx answers are final.
 */
export function createAdminWeeklyResetsHandlers(deps: AdminWeeklyResetsDeps): {
  getCapabilities: (req: ServerRequest, res: Response) => Promise<Response>;
  createReset: (req: ServerRequest, res: Response) => Promise<Response>;
  getReset: (req: ServerRequest, res: Response) => Promise<Response>;
} {
  const { getAppConfig, resetWindow, getWeeklyReset, recordAuditEntry } = deps;

  async function getCapabilities(req: ServerRequest, res: Response) {
    try {
      const appConfig = await getAppConfig({ tenantId: req.user?.tenantId });
      const balance = getBalanceConfig(appConfig);
      const policy = balance?.enabled ? resolveWeeklyPolicy(balance.weekly) : undefined;
      if (!policy) {
        return res.status(200).json({ version: CAPABILITIES_VERSION, weeklyEnabled: false });
      }
      const { tz, weekday, hour } = policy.reset;
      const { windowStart, resetsAt } = weekWindow(new Date(), tz, weekday, hour);
      return res.status(200).json({
        version: CAPABILITIES_VERSION,
        weeklyEnabled: true,
        maxResetsPerWeek: policy.maxResetsPerWeek,
        timezone: tz,
        windowStart,
        resetsAt,
      });
    } catch (error) {
      logger.error('[adminWeeklyResets] capabilities error:', error);
      return res.status(500).json({ error: 'Failed to read balance configuration' });
    }
  }

  /** Exactly-once per (action, user, operationId): a replay re-ensures, never duplicates. */
  async function audit(caller: Caller, receipt: WeeklyResetReceipt, onBehalfOf?: string) {
    const entry = await recordAuditEntry(
      {
        action: WEEKLY_RESET_AUDIT_ACTION,
        outcome: 'success',
        severity: 'warning',
        actor: { type: 'user', id: caller.id, name: caller.name },
        target: { type: 'user', id: receipt.userId },
        metadata: {
          operationId: receipt.operationId,
          bar: receipt.bar,
          reason: receipt.reason,
          applied: receipt.applied,
          windowStart: receipt.windowStart.toISOString(),
          resetAt: receipt.resetAt.toISOString(),
          resetsThisWeek: receipt.resetsThisWeek,
          onBehalfOf: onBehalfOf ?? null,
        },
        idempotencyKey: `weekly-reset:${receipt.userId}:${receipt.operationId}`,
        tenantId: caller.tenantId,
      },
      { failClosed: true },
    );
    if (!entry) {
      throw new Error(`audit entry for weekly reset ${receipt.operationId} was not written`);
    }
  }

  async function createReset(req: ServerRequest, res: Response) {
    const parsed = parseResetRequest(req.body as unknown);
    if (!parsed.ok) {
      return res.status(ERROR_STATUS[parsed.code]).json({ code: parsed.code, error: parsed.error });
    }
    const caller = callerOf(req);
    if (!caller) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const request = parsed.value;
    let result: WeeklyResetResult;
    try {
      result = await resetWindow({
        user: request.userId,
        bar: request.bar,
        reason: request.reason,
        actor: caller.id,
        operationId: request.operationId,
        expectedWindowStart: request.expectedWindowStart,
      });
    } catch (error) {
      logger.error('[adminWeeklyResets] reset error:', error);
      return sendError(res, 'OUTCOME_UNKNOWN');
    }
    if (!result.ok) {
      return sendError(res, result.error.code);
    }
    try {
      await audit(caller, result.value, request.onBehalfOf);
    } catch (error) {
      /** The reset stands; the replay the client owes writes the missing audit entry. */
      logger.error('[adminWeeklyResets] audit error:', error);
      return sendError(res, 'OUTCOME_UNKNOWN');
    }
    return res
      .status(result.replayed ? 200 : 201)
      .json({ ...result.value, replayed: result.replayed });
  }

  async function getReset(req: ServerRequest, res: Response) {
    const { userId, operationId } = req.params as { userId?: string; operationId?: string };
    if (typeof userId !== 'string' || !isValidObjectIdString(userId)) {
      return sendError(res, 'INVALID_REQUEST', 'userId must be an ObjectId');
    }
    if (typeof operationId !== 'string' || !UUID_RE.test(operationId)) {
      return sendError(res, 'INVALID_REQUEST', 'operationId must be a UUID');
    }
    try {
      const receipt = await getWeeklyReset({
        user: userId.toLowerCase(),
        operationId: operationId.toLowerCase(),
      });
      if (!receipt) {
        return res.status(404).json({ code: 'OPERATION_NOT_FOUND', error: 'Operation not found' });
      }
      return res.status(200).json(receipt);
    } catch (error) {
      logger.error('[adminWeeklyResets] read error:', error);
      return res.status(500).json({ error: 'Failed to read the operation' });
    }
  }

  return { getCapabilities, createReset, getReset };
}
