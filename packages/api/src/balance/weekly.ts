import type { TWeeklyLimit } from 'librechat-data-provider';

/** Resolves an already-validated enabled policy; absent base limits violate that contract. */
export function resolveWeeklyLimit(
  config: Partial<TWeeklyLimit> & { groups: Record<string, Partial<TWeeklyLimit> | undefined> },
  groups: readonly string[],
): TWeeklyLimit {
  if (config.general == null || config.premium == null) {
    throw new Error('Enabled weekly limits are missing');
  }
  const limit = { general: config.general, premium: config.premium };
  for (const name of groups) {
    const override = Object.prototype.hasOwnProperty.call(config.groups, name)
      ? config.groups[name]
      : undefined;
    if (override) {
      limit.general = Math.max(limit.general, override.general ?? limit.general);
      limit.premium = Math.max(limit.premium, override.premium ?? limit.premium);
    }
  }
  return limit;
}
