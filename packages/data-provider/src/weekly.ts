import { Cron } from 'croner';
import type { TCustomConfig, TWeeklyBalanceConfig } from './config';
import { weeklyBalanceSchema } from './config';

const policies = new WeakMap<object, TWeeklyBalanceConfig>();

/** Server config is already validated; fill optional input defaults for non-HTTP callers. */
export function resolveWeeklyPolicy(
  weekly: NonNullable<TCustomConfig['balance']>['weekly'],
): TWeeklyBalanceConfig | undefined {
  if (!weekly?.enabled) {
    return undefined;
  }
  const cached = policies.get(weekly);
  if (cached) {
    return cached;
  }
  const policy = weeklyBalanceSchema.parse(weekly);
  policies.set(weekly, policy);
  return policy;
}

export type WeeklyBar = 'general' | 'premium';

const windows = new Map<string, { start: number; end: number }>();

/**
 * The schedule occurrence at or before `now` and the first one after it, memoized per schedule
 * until `now` leaves the cached window. `lookbackMs` must reach past the previous occurrence
 * including a DST shift; `runs` must cover that span plus the next occurrence.
 */
export function cronWindow(
  now: Date,
  pattern: string,
  tz: string,
  lookbackMs: number,
  runs: number,
): { windowStart: Date; resetsAt: Date } {
  const key = JSON.stringify([pattern, tz]);
  const cached = windows.get(key);
  if (cached && now.getTime() >= cached.start && now.getTime() < cached.end) {
    return { windowStart: new Date(cached.start), resetsAt: new Date(cached.end) };
  }
  const after = new Date(now.getTime() - lookbackMs);
  const cron = new Cron(pattern, { timezone: tz, paused: true });
  let windowStart: Date | undefined;
  let resetsAt: Date | undefined;
  for (const occurrence of cron.nextRuns(runs, after)) {
    if (occurrence <= now) {
      windowStart = occurrence;
    } else {
      resetsAt = occurrence;
      break;
    }
  }
  if (!windowStart || !resetsAt) {
    throw new RangeError('Window could not be resolved');
  }
  windows.set(key, { start: windowStart.getTime(), end: resetsAt.getTime() });
  return { windowStart, resetsAt };
}

const DAY_MS = 24 * 60 * 60 * 1000;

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
  return cronWindow(now, `0 ${hour} * * ${weekday}`, tz, 8 * DAY_MS, 3);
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
