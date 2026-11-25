import { resolveWeeklyPolicy } from 'librechat-data-provider';
import type { TWeeklyBalanceConfig } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import type { GetAppConfigOptions } from '~/app/service';
import { getBalanceConfig } from '~/app/config';

export interface WeeklyPolicyResolverDeps {
  getAppConfig: (options?: GetAppConfigOptions) => Promise<AppConfig>;
  /** The target user's config scope; `null` when the user does not exist. */
  findUserScope: (user: string) => Promise<{ role?: string; tenantId?: string } | null>;
}

/**
 * Server-owned weekly policy of a user, resolved the way the balance middleware resolves it
 * (role, user and tenant scope). Never trusts a policy supplied by an HTTP body.
 */
export function createWeeklyPolicyResolver({
  getAppConfig,
  findUserScope,
}: WeeklyPolicyResolverDeps): (user: string) => Promise<TWeeklyBalanceConfig | undefined> {
  return async (user) => {
    const scope = await findUserScope(user);
    if (!scope) {
      return undefined;
    }
    const appConfig = await getAppConfig({
      role: scope.role,
      userId: user,
      tenantId: scope.tenantId,
    });
    const balance = getBalanceConfig(appConfig);
    return balance?.enabled ? resolveWeeklyPolicy(balance.weekly) : undefined;
  };
}
