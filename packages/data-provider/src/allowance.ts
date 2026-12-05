import type { TAllowanceBalanceConfig, TAllowanceModel, TCustomConfig } from './config';
import { allowanceBalanceSchema } from './config';
import { normalizeEndpointName } from './utils';
import { cronWindow } from './weekly';

const policies = new WeakMap<object, TAllowanceBalanceConfig>();

/** Server config is already validated; fill optional input defaults for non-HTTP callers. */
export function resolveAllowancePolicy(
  allowance: NonNullable<TCustomConfig['balance']>['allowance'],
): TAllowanceBalanceConfig | undefined {
  if (!allowance?.enabled) {
    return undefined;
  }
  const cached = policies.get(allowance);
  if (cached) {
    return cached;
  }
  const policy = allowanceBalanceSchema.parse(allowance);
  policies.set(allowance, policy);
  return policy;
}

/**
 * Whether a call is billed to the allowance: only the exact `(endpoint, billed model)` pair
 * listed counts, after resolving the endpoint alias. Unlike `classifyWeeklyModel` there is no
 * suffix matching, so the same model id served by another endpoint stays on the normal bars.
 */
export function classifyAllowance(
  endpoint: string | undefined,
  model: string | undefined,
  models: readonly TAllowanceModel[],
): boolean {
  if (!endpoint || !model) {
    return false;
  }
  const name = normalizeEndpointName(endpoint);
  return models.some(
    (listed) => listed.model === model && normalizeEndpointName(listed.endpoint) === name,
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The calendar month holding `now`, starting on `day` at `hour` local time in `tz`. Inclusive
 * start, strictly future reset; the same schedule engine and DST semantics as `weekWindow`.
 */
export function allowanceWindow(
  now: Date,
  tz: string,
  day: number,
  hour: number,
): { windowStart: Date; resetsAt: Date } {
  if (
    !Number.isFinite(now.getTime()) ||
    !Number.isInteger(day) ||
    day < 1 ||
    day > 28 ||
    !Number.isInteger(hour) ||
    hour < 0 ||
    hour > 23
  ) {
    throw new RangeError('Invalid allowance window parameters');
  }
  // 35 days reach past the previous start across DST; four runs always include the next one.
  return cronWindow(now, `0 ${hour} ${day} * *`, tz, 35 * DAY_MS, 4);
}
