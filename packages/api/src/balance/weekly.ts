import { Cron } from 'croner';
import type { TWeeklyBalanceConfig, TWeeklyLimit } from 'librechat-data-provider';
import type { WeeklyBar } from '@librechat/data-schemas';

/** Local weekly boundary, inclusive; Intl-backed timezone handling follows schedule DST semantics. */
export function weekWindowStart(now: Date, tz: string, weekday: number, hour: number): Date {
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
  // Eight days includes the preceding weekly occurrence even across a DST transition.
  const after = new Date(now.getTime() - 8 * 24 * 60 * 60 * 1000);
  const cron = new Cron(`0 ${hour} * * ${weekday}`, { timezone: tz, paused: true });
  const occurrences = cron.nextRuns(2, after);
  let start: Date | undefined;
  for (const occurrence of occurrences) {
    if (occurrence <= now) {
      start = occurrence;
    }
  }
  if (!start) {
    throw new RangeError('Weekly window could not be resolved');
  }
  return start;
}

/** Pass the resolved billing model, including for routed and auxiliary calls. */
export function classifyWeeklyModel(
  model: string | undefined,
  premiumModels: readonly string[],
): WeeklyBar {
  return model != null && premiumModels.includes(model) ? 'premium' : 'general';
}

export function resolveWeeklyLimit(
  config: Pick<TWeeklyBalanceConfig, 'general' | 'premium' | 'groups'>,
  groups: readonly string[],
): TWeeklyLimit {
  const limit = { general: config.general, premium: config.premium };
  for (const name of groups) {
    const override = Object.prototype.hasOwnProperty.call(config.groups, name)
      ? config.groups[name]
      : undefined;
    if (override) {
      limit.general = Math.max(limit.general, override.general);
      limit.premium = Math.max(limit.premium, override.premium);
    }
  }
  return limit;
}
