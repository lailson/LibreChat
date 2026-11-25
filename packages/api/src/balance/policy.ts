import { resolveWeeklyPolicy } from 'librechat-data-provider';
import type { AppConfig, IBalanceUpdate } from '@librechat/data-schemas';
import type { TWeeklyBalanceConfig } from 'librechat-data-provider';
import type { GetAppConfigOptions } from '~/app/service';
import { buildInitialBalance } from '~/middleware/checkBalance';
import { getBalanceConfig } from '~/app/config';

export interface WeeklyResetResolverDeps {
  getAppConfig: (options?: GetAppConfigOptions) => Promise<AppConfig>;
  /** The target user's config scope; `null` when the user does not exist. */
  findUserScope: (user: string) => Promise<{ role?: string; tenantId?: string } | null>;
}

export interface WeeklyResetResolvers {
  resolvePolicy: (user: string) => Promise<TWeeklyBalanceConfig | undefined>;
  /** What the first admission would create the user's balance with (`buildInitialBalance`). */
  resolveInitialBalance: (user: string) => Promise<IBalanceUpdate | undefined>;
}

/**
 * Server-owned balance settings of a reset's target user, resolved the way the balance
 * middleware resolves them (role, user and tenant scope). Never trusts an HTTP body.
 */
export function createWeeklyResetResolvers({
  getAppConfig,
  findUserScope,
}: WeeklyResetResolverDeps): WeeklyResetResolvers {
  async function balanceOf(user: string) {
    const scope = await findUserScope(user);
    if (!scope) {
      return null;
    }
    const appConfig = await getAppConfig({
      role: scope.role,
      userId: user,
      tenantId: scope.tenantId,
    });
    return getBalanceConfig(appConfig);
  }
  return {
    resolvePolicy: async (user) => {
      const balance = await balanceOf(user);
      return balance?.enabled ? resolveWeeklyPolicy(balance.weekly) : undefined;
    },
    resolveInitialBalance: async (user) => {
      const balance = await balanceOf(user);
      return balance ? buildInitialBalance(user, balance) : undefined;
    },
  };
}
