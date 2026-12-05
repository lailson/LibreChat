/** Verbatim copy of `utils/admission.ts` at origin/main 169340ca76, before #665: the differential baseline. */
import { weekWindow } from 'librechat-data-provider';
import type { TWeeklyBalanceConfig, WeeklyBar } from 'librechat-data-provider';
import type { IBalance, IBalanceReservation } from '~/types';
import { isAutoRefillDue } from '../refill';

export function weeklyReservationTotals(
  reservations: IBalanceReservation[] | undefined,
  windowStart: Date,
  now?: Date,
): { general: number; premium: number } {
  const totals = { general: 0, premium: 0 };
  for (const held of reservations ?? []) {
    if (
      (!now || held.expiresAt > now) &&
      held.weekly?.windowStart.getTime() === windowStart.getTime()
    ) {
      totals[held.weekly.bar] += held.weekly.amount;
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
  const { tz, weekday, hour } = weekly.reset;
  const { windowStart } = weekWindow(now, tz, weekday, hour);
  const current = record.weekly?.windowStart.getTime() === windowStart.getTime();
  const { used, limit } = weeklyUsageView(record, weekly, now)[bar];
  const remaining = Math.max(0, limit - used - (current ? (record.weekly?.reserved[bar] ?? 0) : 0));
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
  const { tz, weekday, hour } = policy.reset;
  const { windowStart, resetsAt } = weekWindow(now, tz, weekday, hour);
  const current = record.weekly?.windowStart.getTime() === windowStart.getTime();
  const view = (bar: WeeklyBar) => {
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
