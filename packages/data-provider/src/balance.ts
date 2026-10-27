export const REFILL_INTERVAL_UNITS = [
  'seconds',
  'minutes',
  'hours',
  'days',
  'weeks',
  'months',
] as const;

export type RefillIntervalUnit = (typeof REFILL_INTERVAL_UNITS)[number];

/** How long an unreleased in-flight balance reservation keeps counting against the balance. */
export const DEFAULT_BALANCE_RESERVATION_TTL_MS = 30 * 60 * 1000;
/** Shortest reservation TTL; a live reservation is renewed every half TTL. */
export const MIN_BALANCE_RESERVATION_TTL_MS = 10 * 1000;

/** Fork: the audit reconcile runs daily at 04:00 São Paulo time, off peak. */
export const DEFAULT_BALANCE_AUDIT_RECONCILE_SCHEDULE = '0 4 * * *';
export const DEFAULT_BALANCE_AUDIT_RECONCILE_TIMEZONE = 'America/Sao_Paulo';
/** Twice the daily interval, so one missed run is covered by the next. */
export const DEFAULT_BALANCE_AUDIT_RECONCILE_WINDOW_HOURS = 48;

function ensureExhaustive(value: never): void {
  void value;
}

export function getRefillEligibilityDate(
  lastRefill: Date,
  value: number,
  unit: RefillIntervalUnit,
): Date {
  const result = new Date(lastRefill);
  switch (unit) {
    case 'seconds':
      result.setSeconds(result.getSeconds() + value);
      return result;
    case 'minutes':
      result.setMinutes(result.getMinutes() + value);
      return result;
    case 'hours':
      result.setHours(result.getHours() + value);
      return result;
    case 'days':
      result.setDate(result.getDate() + value);
      return result;
    case 'weeks':
      result.setDate(result.getDate() + value * 7);
      return result;
    case 'months':
      result.setMonth(result.getMonth() + value);
      return result;
    default: {
      ensureExhaustive(unit);
      return result;
    }
  }
}
