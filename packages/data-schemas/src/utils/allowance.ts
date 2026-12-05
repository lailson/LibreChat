import type { AllowanceUsage } from '~/types';

/** A window's use; a record or window entry that does not exist yet has used nothing. */
export function allowanceUsage(
  record: { allowance?: AllowanceUsage[] } | null | undefined,
  windowStart: Date,
): Pick<AllowanceUsage, 'used' | 'reserved'> {
  const entry = record?.allowance?.find(
    (window) => window.windowStart.getTime() === windowStart.getTime(),
  );
  return { used: entry?.used ?? 0, reserved: entry?.reserved ?? 0 };
}
