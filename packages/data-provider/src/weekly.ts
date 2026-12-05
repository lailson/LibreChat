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
  /** Lookback and runs are part of the key: a warm entry must never answer a call that fails cold. */
  const key = JSON.stringify([pattern, tz, lookbackMs, runs]);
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

/**
 * The local day holding `now`, starting at `hour` in `tz`. Inclusive start, strictly future reset.
 * Two days of lookback reach the previous start across a 25-hour DST day; four runs include the
 * next start.
 */
export function dayWindow(
  now: Date,
  tz: string,
  hour: number,
): { windowStart: Date; resetsAt: Date } {
  if (!Number.isFinite(now.getTime()) || !Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new RangeError('Invalid daily window parameters');
  }
  return cronWindow(now, `0 ${hour} * * *`, tz, 2 * DAY_MS, 4);
}

export type WeeklyWindowUnit = 'day' | 'week';

/** A bar's window unit; a bar the config does not name keeps the weekly window. */
export function weeklyBarUnit(
  policy: Pick<TWeeklyBalanceConfig, 'windows'>,
  bar: WeeklyBar,
): WeeklyWindowUnit {
  return policy.windows?.[bar] ?? 'week';
}

/** The window `bar` is judged in at `now`: the local day, or the week of `policy.reset`. */
export function weeklyBarWindow(
  policy: Pick<TWeeklyBalanceConfig, 'windows' | 'reset'>,
  bar: WeeklyBar,
  now: Date,
): { windowStart: Date; resetsAt: Date } {
  const { tz, weekday, hour } = policy.reset;
  return weeklyBarUnit(policy, bar) === 'day'
    ? dayWindow(now, tz, hour)
    : weekWindow(now, tz, weekday, hour);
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
