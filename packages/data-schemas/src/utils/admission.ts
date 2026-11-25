import { weekWindow } from 'librechat-data-provider';
import type { TWeeklyBalanceConfig, WeeklyBar } from 'librechat-data-provider';
import type { IBalance, IBalanceReservation } from '~/types';
import { isAutoRefillDue } from './refill';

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
  const limit = record.weeklyLimit?.[bar] ?? weekly[bar] ?? 0;
  const remaining = Math.max(
    0,
    limit -
      (current ? (record.weekly?.used[bar] ?? 0) : 0) -
      (current ? (record.weekly?.reserved[bar] ?? 0) : 0),
  );
  const available = remaining + (bar === 'general' ? extra : 0);
  const weeklyAmount = Math.min(Math.max(0, amount), remaining);
  return {
    available,
    admitted: available > 0 && available >= amount,
    refillDue: false,
    weeklyAmount,
    extraAmount: Math.max(0, amount - weeklyAmount),
    windowStart,
  };
}
