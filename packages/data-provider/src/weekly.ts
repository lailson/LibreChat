import { Cron } from 'croner';
import type { TCustomConfig, TWeeklyBalanceConfig } from './config';

/** Server config is already validated; fill optional input defaults for non-HTTP callers. */
export function resolveWeeklyPolicy(
  weekly: NonNullable<TCustomConfig['balance']>['weekly'],
): TWeeklyBalanceConfig | undefined {
  if (!weekly?.enabled) {
    return undefined;
  }
  return {
    enabled: true,
    general: weekly.general ?? 0,
    premium: weekly.premium ?? 0,
    reset: {
      tz: weekly.reset?.tz ?? 'America/Fortaleza',
      weekday: weekly.reset?.weekday ?? 6,
      hour: weekly.reset?.hour ?? 0,
    },
    premiumModels: weekly.premiumModels ?? [],
    groups: {},
    maxResetsPerWeek: weekly.maxResetsPerWeek ?? 1,
  };
}

export type WeeklyBar = 'general' | 'premium';

const windows = new Map<string, { start: number; end: number }>();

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
  const key = JSON.stringify([tz, weekday, hour]);
  const cached = windows.get(key);
  if (cached && now.getTime() >= cached.start && now.getTime() < cached.end) {
    return { windowStart: new Date(cached.start), resetsAt: new Date(cached.end) };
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
  windows.set(key, { start: windowStart.getTime(), end: resetsAt.getTime() });
  return { windowStart, resetsAt };
}

export function weekWindowStart(now: Date, tz: string, weekday: number, hour: number): Date {
  return weekWindow(now, tz, weekday, hour).windowStart;
}

/** Pass the resolved billing model, including for routed and auxiliary calls. */
export function classifyWeeklyModel(
  model: string | undefined,
  premiumModels: readonly string[],
  priceKey?: (model: string) => string | undefined,
): WeeklyBar {
  if (model == null) {
    return 'general';
  }
  const normalize = (value: string) => {
    const resolved = priceKey?.(value) ?? value;
    return resolved.slice(resolved.lastIndexOf('/') + 1).toLowerCase();
  };
  const key = normalize(model);
  return premiumModels.some((premium) => normalize(premium) === key) ? 'premium' : 'general';
}
