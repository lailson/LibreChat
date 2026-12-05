import { weekWindow, resolveWeeklyPolicy } from 'librechat-data-provider';
import { logger, weeklyUsageView, isValidObjectIdString } from '@librechat/data-schemas';
import type { TWeeklyBalanceConfig, TWeeklyLimit, WeeklyBar } from 'librechat-data-provider';
import type { AppConfig, IBalance, IUser } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { GetAppConfigOptions } from '~/app/service';
import type { ServerRequest } from '~/types/http';
import { resolveWeeklyLimit } from '~/balance/weekly';
import { getBalanceConfig } from '~/app/config';

export const WEEKLY_USAGE_VERSION = 1;

/** One bar as the panel shows it: settled usage and live holds kept apart, excess explicit. */
export interface AdminWeeklyBar {
  /** Settled usage in the current window (zero when the stored window is not the current one). */
  used: number;
  /** Holds of in-flight requests in the current window; not consumption yet. */
  reserved: number;
  /** The limit admission compares against now: the user's snapshot, else the policy base. */
  limit: number;
  /** `used + reserved`, the total admission compares with the limit. */
  taken: number;
  /** Floor of used/limit in percent, NOT clamped: above 100 means settled usage over the limit. */
  pctUsed: number | null;
  /** Floor of taken/limit in percent, NOT clamped; the user's own bar shows min(100, this). */
  pctTaken: number | null;
  /** `max(0, taken - limit)`. */
  excess: number;
  /** A limit of zero (or less) makes the bar unavailable; percentages are then null. */
  unavailable: boolean;
}

export interface AdminWeeklyWindow {
  timezone: string;
  weekday: number;
  hour: number;
  windowStart: string;
  resetsAt: string;
  /** Window stored on the balance record, null when the user has no weekly usage yet. */
  recordedWindowStart: string | null;
  /**
   * The stored window differs from the current one (an earlier week, or a window opened
   * under a since-changed reset rule): its usage and holds no longer count, as in admission.
   */
  rolledOver: boolean;
}

export interface AdminWeeklyLimits {
  /** Where `bars.*.limit` came from. */
  source: 'snapshot' | 'policy';
  /**
   * The limit the user's groups resolve to right now (what the next request will snapshot).
   * Null with `currentError` when the group lookup failed: never read as zero.
   */
  current: TWeeklyLimit | null;
  currentError?: 'GROUPS_UNAVAILABLE';
  /** The snapshot differs from `current`; null when either side is unknown. */
  snapshotStale: boolean | null;
}

export type AdminWeeklyUsage =
  | { version: number; userId: string; state: 'balance_disabled' }
  | { version: number; userId: string; state: 'weekly_disabled' }
  | {
      version: number;
      userId: string;
      state: 'no_balance';
      window: AdminWeeklyWindow;
      limits: AdminWeeklyLimits;
    }
  | {
      version: number;
      userId: string;
      state: 'ok';
      window: AdminWeeklyWindow;
      limits: AdminWeeklyLimits;
      bars: Record<WeeklyBar, AdminWeeklyBar>;
      /** Credits beyond the weekly limit: `max(0, tokenCredits - reservedCredits)`; general bar only. */
      extra: { available: number; appliesTo: 'general' };
    };

type TargetUser = Pick<IUser, 'role' | 'tenantId' | 'idOnTheSource'>;

export interface AdminWeeklyUsageDeps {
  getAppConfig: (options?: GetAppConfigOptions) => Promise<AppConfig>;
  getUserById: (userId: string, fields?: string) => Promise<TargetUser | null>;
  /** Must refresh live holds (`includeReservedCredits: true`); never writes. */
  findBalanceByUser: (
    userId: string,
    options?: { includeReservedCredits?: boolean },
  ) => Promise<IBalance | null>;
  findBalanceGroupNames: (memberId: string, tenantId?: string) => Promise<string[]>;
  now?: () => Date;
}

const BARS: readonly WeeklyBar[] = ['general', 'premium'];

function percent(value: number, limit: number): number {
  return Math.floor((Math.max(0, value) * 100) / limit);
}

export function adminBar(usage: { used: number; reserved: number; limit: number }): AdminWeeklyBar {
  const used = Math.max(0, usage.used);
  const reserved = Math.max(0, usage.reserved);
  const taken = used + reserved;
  const unavailable = !(usage.limit > 0);
  return {
    used,
    reserved,
    limit: usage.limit,
    taken,
    pctUsed: unavailable ? null : percent(used, usage.limit),
    pctTaken: unavailable ? null : percent(taken, usage.limit),
    excess: Math.max(0, taken - Math.max(0, usage.limit)),
    unavailable,
  };
}

function windowOf(policy: TWeeklyBalanceConfig, record: IBalance | null, now: Date) {
  const { tz, weekday, hour } = policy.reset;
  const { windowStart, resetsAt } = weekWindow(now, tz, weekday, hour);
  const recorded = record?.weekly?.windowStart ?? null;
  return {
    timezone: tz,
    weekday,
    hour,
    windowStart: windowStart.toISOString(),
    resetsAt: resetsAt.toISOString(),
    recordedWindowStart: recorded ? recorded.toISOString() : null,
    rolledOver: recorded != null && recorded.getTime() !== windowStart.getTime(),
  };
}

function sameLimit(a: Partial<TWeeklyLimit> | undefined, b: TWeeklyLimit): boolean {
  return a?.general === b.general && a?.premium === b.premium;
}

/**
 * Fork: read-only weekly usage of one user for the operations panel. Mirrors admission
 * (`weeklyUsageView`/`balanceAdmission`): it never writes the balance, never syncs the snapshot
 * and never rebuilds bars from transactions. `GET /api/balance` stays the user's percent-only view.
 */
export function createAdminWeeklyUsageHandlers(deps: AdminWeeklyUsageDeps): {
  getUsage: (req: ServerRequest, res: Response) => Promise<Response>;
} {
  const { getAppConfig, getUserById, findBalanceByUser, findBalanceGroupNames } = deps;
  const now = deps.now ?? (() => new Date());

  async function currentLimit(
    policy: TWeeklyBalanceConfig,
    userId: string,
    target: TargetUser,
  ): Promise<{ current: TWeeklyLimit | null; currentError?: 'GROUPS_UNAVAILABLE' }> {
    const config = { ...policy, groups: policy.groups ?? {} };
    if (Object.keys(config.groups).length === 0) {
      return { current: resolveWeeklyLimit(config, []) };
    }
    try {
      const groups = await findBalanceGroupNames(
        target.idOnTheSource || userId,
        target.tenantId ?? undefined,
      );
      return { current: resolveWeeklyLimit(config, groups) };
    } catch (error) {
      logger.warn('[adminWeeklyUsage] group lookup failed:', error);
      return { current: null, currentError: 'GROUPS_UNAVAILABLE' };
    }
  }

  async function getUsage(req: ServerRequest, res: Response) {
    const { userId: raw } = req.params as { userId?: string };
    if (typeof raw !== 'string' || !isValidObjectIdString(raw)) {
      return res.status(400).json({ code: 'INVALID_REQUEST', error: 'userId must be an ObjectId' });
    }
    const userId = raw.toLowerCase();
    try {
      const target = await getUserById(userId, 'role tenantId idOnTheSource');
      /** Deny by default: another tenant's user is indistinguishable from a missing one. */
      if (!target || (target.tenantId ?? null) !== (req.user?.tenantId ?? null)) {
        return res.status(404).json({ code: 'USER_NOT_FOUND', error: 'User not found' });
      }
      const appConfig = await getAppConfig({
        role: target.role,
        userId,
        idOnTheSource: target.idOnTheSource ?? null,
        tenantId: target.tenantId ?? undefined,
        /** A policy that could not be resolved must not read as the target's effective one. */
        failClosed: true,
        /** Runtime augmentation (code environments) is irrelevant to the balance policy. */
        skipRuntimeAugmentation: true,
      });
      const balance = getBalanceConfig(appConfig);
      const base = { version: WEEKLY_USAGE_VERSION, userId };
      if (!balance?.enabled) {
        return res.status(200).json({ ...base, state: 'balance_disabled' });
      }
      const policy = resolveWeeklyPolicy(balance.weekly);
      if (!policy) {
        return res.status(200).json({ ...base, state: 'weekly_disabled' });
      }
      const at = now();
      const [record, resolved] = await Promise.all([
        findBalanceByUser(userId, { includeReservedCredits: true }),
        currentLimit(policy, userId, target),
      ]);
      const snapshot = record?.weeklyLimit;
      const limits: AdminWeeklyLimits = {
        source: snapshot?.general != null || snapshot?.premium != null ? 'snapshot' : 'policy',
        ...resolved,
        snapshotStale: resolved.current && snapshot ? !sameLimit(snapshot, resolved.current) : null,
      };
      const window = windowOf(policy, record, at);
      if (!record) {
        const body: AdminWeeklyUsage = { ...base, state: 'no_balance', window, limits };
        return res.status(200).json(body);
      }
      const view = weeklyUsageView(record, policy, at);
      const bars = Object.fromEntries(BARS.map((bar) => [bar, adminBar(view[bar])])) as Record<
        WeeklyBar,
        AdminWeeklyBar
      >;
      const body: AdminWeeklyUsage = {
        ...base,
        state: 'ok',
        window,
        limits,
        bars,
        extra: {
          available: Math.max(0, (record.tokenCredits ?? 0) - (record.reservedCredits ?? 0)),
          appliesTo: 'general',
        },
      };
      return res.status(200).json(body);
    } catch (error) {
      logger.error('[adminWeeklyUsage] read error:', error);
      return res
        .status(500)
        .json({ code: 'READ_FAILED', error: 'Failed to read the weekly usage' });
    }
  }

  return { getUsage };
}
