import { weeklyUsageView } from '@librechat/data-schemas';
import { weekWindow, weeklyBarUnit, resolveWeeklyPolicy } from 'librechat-data-provider';
import type {
  TWeeklyBalanceConfig,
  TWeeklyBalanceView,
  TBalanceResponse,
  TWeeklyBarView,
  WeeklyBar,
} from 'librechat-data-provider';
import type { BalanceConfig, IBalance } from '@librechat/data-schemas';
import type { Request, Response } from 'express';

export type BalanceRecord = Pick<
  IBalance,
  | 'tokenCredits'
  | 'reservedCredits'
  | 'autoRefillEnabled'
  | 'refillIntervalValue'
  | 'refillIntervalUnit'
  | 'lastRefill'
  | 'refillAmount'
  | 'weekly'
  | 'weeklyLimit'
>;

/** Set by `createSetBalanceConfig`; never serialized. */
export type BalanceLocals = {
  balanceData?: IBalance | null;
  balanceConfigEnabled?: boolean;
  balanceConfig?: BalanceConfig | null;
  /** `balanceData` came from a read with live reservations, so the weekly view can reuse it. */
  balanceDataHasReservations?: boolean;
};

/** Percent of the limit taken by usage plus live holds, the same total admission compares. */
function barView(usage: { used: number; reserved: number; limit: number }): TWeeklyBarView {
  if (usage.limit <= 0) {
    return { pct: 0, unavailable: true };
  }
  const taken = Math.max(0, usage.used) + Math.max(0, usage.reserved);
  return { pct: Math.min(100, Math.floor((taken * 100) / usage.limit)), unavailable: false };
}

function weeklyView(
  record: BalanceRecord,
  policy: TWeeklyBalanceConfig,
  now: Date,
): TWeeklyBalanceView {
  const usage = weeklyUsageView(record, policy, now);
  const { tz, weekday, hour } = policy.reset;
  const bar = (name: WeeklyBar): TWeeklyBarView =>
    weeklyBarUnit(policy, name) === 'day'
      ? { ...barView(usage[name]), window: 'day', resetsAt: usage[name].resetsAt.toISOString() }
      : barView(usage[name]);
  const bars: Record<WeeklyBar, TWeeklyBarView> = {
    general: bar('general'),
    premium: bar('premium'),
  };
  return {
    resetsAt: weekWindow(now, tz, weekday, hour).resetsAt.toISOString(),
    timezone: policy.reset.tz,
    ...bars,
    extra: Math.max(0, (record.tokenCredits ?? 0) - (record.reservedCredits ?? 0)),
  };
}

/**
 * Explicit public projection of a balance record. Weekly limits, raw usage, reservations and
 * reset audit stay on the server: the user sees percentages only.
 */
export function projectBalance(
  record: BalanceRecord,
  policy?: TWeeklyBalanceConfig,
  now: Date = new Date(),
): TBalanceResponse {
  const body: TBalanceResponse = {
    tokenCredits: record.tokenCredits,
    autoRefillEnabled: record.autoRefillEnabled === true,
  };
  if (body.autoRefillEnabled) {
    const { refillIntervalValue, refillIntervalUnit, lastRefill, refillAmount } = record;
    Object.assign(body, { refillIntervalValue, refillIntervalUnit, lastRefill, refillAmount });
  }
  if (policy) {
    body.weekly = weeklyView(record, policy, now);
  }
  return body;
}

export interface BalanceControllerOptions {
  findBalanceByUser: (
    userId: string,
    options?: { includeReservedCredits?: boolean },
  ) => Promise<IBalance | null>;
  now?: () => Date;
}

/** GET /api/balance; runs after `createSetBalanceConfig`, which fills `res.locals`. */
export function createBalanceController({
  findBalanceByUser,
  now = () => new Date(),
}: BalanceControllerOptions): (req: Request, res: Response) => Promise<void> {
  return async (req, res) => {
    const locals = res.locals as BalanceLocals;
    if (locals.balanceConfigEnabled === false) {
      res.sendStatus(204);
      return;
    }
    const userId = (req.user as { id: string }).id;
    const policy = resolveWeeklyPolicy(locals.balanceConfig?.weekly);
    const loaded = policy && !locals.balanceDataHasReservations ? undefined : locals.balanceData;
    const record =
      loaded ??
      (await (policy
        ? findBalanceByUser(userId, { includeReservedCredits: true })
        : findBalanceByUser(userId)));
    if (!record) {
      res.status(404).json({ error: 'Balance not found' });
      return;
    }
    res.status(200).json(projectBalance(record, policy, now()));
  };
}
