import { weekWindow, weeklyBarUnit, weeklyBarWindow } from 'librechat-data-provider';
import type { TWeeklyBalanceConfig, WeeklyBar } from 'librechat-data-provider';
import type { IBalance, IBalanceReservation, WeeklyUsage } from '~/types';
import { isAutoRefillDue } from './refill';

export const WEEKLY_BARS: readonly WeeklyBar[] = ['general', 'premium'];

type Window = { windowStart: Date; resetsAt: Date };

/** The week and each bar's window at `now`; a weekly bar's window is the week. */
export function weeklyWindows(
  policy: TWeeklyBalanceConfig,
  now: Date,
): { week: Window } & Record<WeeklyBar, Window> {
  const { tz, weekday, hour } = policy.reset;
  return {
    week: weekWindow(now, tz, weekday, hour),
    general: weeklyBarWindow(policy, 'general', now),
    premium: weeklyBarWindow(policy, 'premium', now),
  };
}

/**
 * The window a record's `bar` counters belong to. With a policy, a weekly bar ignores a day
 * left from an earlier daily config, and a daily bar whose first day was never opened has no
 * window yet (its weekly use is not today's); without one (release, totals), the record is the
 * truth.
 */
export function recordedBarStart(
  weekly: Pick<WeeklyUsage, 'windowStart' | 'barStarts'> | undefined,
  bar: WeeklyBar,
  policy?: Pick<TWeeklyBalanceConfig, 'windows'>,
): Date | undefined {
  if (!weekly) {
    return undefined;
  }
  if (policy && weeklyBarUnit(policy, bar) === 'week') {
    return weekly.windowStart;
  }
  if (policy && weekly.barStarts?.[bar] == null) {
    return undefined;
  }
  return weekly.barStarts?.[bar] ?? weekly.windowStart;
}

/**
 * Live holds per bar in the window the record's counters of that bar belong to. On a bar that is
 * daily in the record, an unexpired hold dated at the week's start is counted too: an image
 * without daily bars (mixed versions, or the switch day) holds in the week, and dropping its hold
 * from the total would let this image admit over it. `liveAt` scopes that rule to live holds.
 */
export function weeklyReservationTotals(
  reservations: IBalanceReservation[] | undefined,
  weekly: Pick<WeeklyUsage, 'windowStart' | 'barStarts'>,
  now?: Date,
  liveAt: Date | undefined = now,
): { general: number; premium: number } {
  const totals = { general: 0, premium: 0 };
  for (const held of reservations ?? []) {
    if (!held.weekly || (now && held.expiresAt <= now)) {
      continue;
    }
    const { bar, windowStart, amount } = held.weekly;
    const start = windowStart.getTime();
    const day = weekly.barStarts?.[bar];
    const weekHold =
      day != null && start === weekly.windowStart.getTime() && (!liveAt || held.expiresAt > liveAt);
    if (start === recordedBarStart(weekly, bar)?.getTime() || weekHold) {
      totals[bar] += amount;
    }
  }
  return totals;
}

export type AdmissionRecord = Pick<
  IBalance,
  | 'tokenCredits'
  | 'reservedCredits'
  | 'weekly'
  | 'weeklyLimit'
  | 'autoRefillEnabled'
  | 'refillAmount'
  | 'lastRefill'
  | 'refillIntervalValue'
  | 'refillIntervalUnit'
>;

/** Shared read-only decision; only the reservation writer may commit this admission. */
export function balanceAdmission(
  record: AdmissionRecord,
  {
    weekly,
    bar = 'general',
    amount = 0,
    now = new Date(),
  }: {
    weekly?: TWeeklyBalanceConfig;
    bar?: WeeklyBar;
    amount?: number;
    now?: Date;
  } = {},
): {
  available: number;
  admitted: boolean;
  refillDue: boolean;
  weeklyAmount: number;
  extraAmount: number;
  windowStart?: Date;
} {
  const extra = Math.max(0, (record.tokenCredits ?? 0) - (record.reservedCredits ?? 0));
  if (!weekly?.enabled) {
    const available = (record.tokenCredits ?? 0) - (record.reservedCredits ?? 0);
    return {
      available,
      admitted: available >= amount,
      refillDue: isAutoRefillDue(record, now),
      weeklyAmount: 0,
      extraAmount: amount,
    };
  }
  const { windowStart } = weeklyBarWindow(weekly, bar, now);
  const { used, reserved, limit } = weeklyUsageView(record, weekly, now)[bar];
  const remaining = Math.max(0, limit - used - reserved);
  const available = remaining + (bar === 'general' ? extra : 0);
  const weeklyAmount = Math.min(Math.max(0, amount), remaining);
  return {
    available,
    admitted: available > 0,
    refillDue: false,
    weeklyAmount,
    extraAmount: bar === 'general' ? Math.min(extra, Math.max(0, amount - weeklyAmount)) : 0,
    windowStart,
  };
}

/** Public projection shared by admission and the balance UI; excludes reservation and reset audit data. */
export function weeklyUsageView(
  record: Pick<AdmissionRecord, 'weekly' | 'weeklyLimit'>,
  policy: TWeeklyBalanceConfig,
  now: Date = new Date(),
): Record<
  WeeklyBar,
  { used: number; reserved: number; limit: number; pct: number; resetsAt: Date }
> {
  const windows = weeklyWindows(policy, now);
  const week = record.weekly?.windowStart.getTime() === windows.week.windowStart.getTime();
  const view = (bar: WeeklyBar) => {
    const { windowStart, resetsAt } = windows[bar];
    const current =
      week && recordedBarStart(record.weekly, bar, policy)?.getTime() === windowStart.getTime();
    const used = current ? (record.weekly?.used[bar] ?? 0) : 0;
    /** Holds of in-flight requests in this window, as admission counts them. */
    const reserved = current ? (record.weekly?.reserved?.[bar] ?? 0) : 0;
    const limit = record.weeklyLimit?.[bar] ?? policy[bar] ?? 0;
    let pct = 0;
    if (used > 0) {
      pct = limit > 0 ? Math.min(100, (used / limit) * 100) : 100;
    }
    return { used, reserved, limit, pct, resetsAt };
  };
  return { general: view('general'), premium: view('premium') };
}
