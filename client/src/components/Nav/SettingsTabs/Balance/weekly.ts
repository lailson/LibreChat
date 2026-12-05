import type { TWeeklyBarView } from 'librechat-data-provider';

/** Product thresholds from task #525: the user is warned at 80% and again at 95%. */
export const WEEKLY_WARNING_PCT = 80;
export const WEEKLY_CRITICAL_PCT = 95;

export type WeeklyBarStatus = 'ok' | 'warning' | 'critical' | 'exhausted' | 'unavailable';

export function weeklyBarStatus(bar: TWeeklyBarView): WeeklyBarStatus {
  if (bar.unavailable) {
    return 'unavailable';
  }
  if (bar.pct >= 100) {
    return 'exhausted';
  }
  if (bar.pct >= WEEKLY_CRITICAL_PCT) {
    return 'critical';
  }
  return bar.pct >= WEEKLY_WARNING_PCT ? 'warning' : 'ok';
}

/** Weekday and time of the reset in the configured zone ("sábado, 00:00"), whatever the browser zone. */
export function formatWeeklyReset(resetsAt: string, timezone: string, locale?: string): string {
  const date = new Date(resetsAt);
  const options: Intl.DateTimeFormatOptions = {
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  };
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: timezone }).format(date);
  } catch {
    return new Intl.DateTimeFormat(locale, options).format(date);
  }
}

/** Local time of a daily reset in the configured zone ("00:00"), whatever the browser zone. */
export function formatDailyReset(resetsAt: string, timezone: string, locale?: string): string {
  const date = new Date(resetsAt);
  const options: Intl.DateTimeFormatOptions = {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  };
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: timezone }).format(date);
  } catch {
    return new Intl.DateTimeFormat(locale, options).format(date);
  }
}
