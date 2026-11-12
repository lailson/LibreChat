import { getRefillEligibilityDate } from 'librechat-data-provider';
import type { IBalance } from '~/types/balance';

/**
 * Whether an auto-refill would top up this balance record at `now`. A partially synced record
 * falls back to interval 0 / `days`, and an unreadable `lastRefill` counts as due, so every
 * reader (the reservation, the schedules gate, the remote-agent precheck) agrees on it.
 */
export function isAutoRefillDue(
  record: Pick<
    IBalance,
    | 'autoRefillEnabled'
    | 'refillAmount'
    | 'lastRefill'
    | 'refillIntervalValue'
    | 'refillIntervalUnit'
  >,
  now: Date = new Date(),
): boolean {
  if (!record.autoRefillEnabled || !(record.refillAmount > 0)) {
    return false;
  }
  const lastRefill = new Date(record.lastRefill ?? 0);
  if (Number.isNaN(lastRefill.getTime())) {
    return true;
  }
  return (
    now >=
    getRefillEligibilityDate(
      lastRefill,
      record.refillIntervalValue ?? 0,
      record.refillIntervalUnit ?? 'days',
    )
  );
}
