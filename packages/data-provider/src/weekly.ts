import { Cron } from 'croner';

export type WeeklyBar = 'general' | 'premium';

/** Inclusive local start and strictly future reset; uses the schedule engine's DST semantics. */
export function weekWindow(
  now: Date,
  tz: string,
  weekday: number,
  hour: number,
): { windowStart: Date; resetsAt: Date } {
  if (
    !Number.isFinite(now.getTime()) ||
    !Number.isInteger(weekday) ||
    weekday < 0 ||
    weekday > 6 ||
    !Number.isInteger(hour) ||
    hour < 0 ||
    hour > 23
  ) {
    throw new RangeError('Invalid weekly window parameters');
  }
  // Eight days includes the previous occurrence across DST; three runs also include the next one.
  const after = new Date(now.getTime() - 8 * 24 * 60 * 60 * 1000);
  const cron = new Cron(`0 ${hour} * * ${weekday}`, { timezone: tz, paused: true });
  let windowStart: Date | undefined;
  let resetsAt: Date | undefined;
  for (const occurrence of cron.nextRuns(3, after)) {
    if (occurrence <= now) {
      windowStart = occurrence;
    } else {
      resetsAt = occurrence;
      break;
    }
  }
  if (!windowStart || !resetsAt) {
    throw new RangeError('Weekly window could not be resolved');
  }
  return { windowStart, resetsAt };
}

export function weekWindowStart(now: Date, tz: string, weekday: number, hour: number): Date {
  return weekWindow(now, tz, weekday, hour).windowStart;
}

/** Pass the resolved billing model, including for routed and auxiliary calls. */
export function classifyWeeklyModel(
  model: string | undefined,
  premiumModels: readonly string[],
): WeeklyBar {
  return model != null && premiumModels.includes(model) ? 'premium' : 'general';
}
