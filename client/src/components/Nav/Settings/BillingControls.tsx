import type { TBalanceResponse } from 'librechat-data-provider';
import AutoRefillSettings from '../SettingsTabs/Balance/AutoRefillSettings';
import { useGetStartupConfig, useGetUserBalance } from '~/data-provider';
import TokenCreditsItem from '../SettingsTabs/Balance/TokenCreditsItem';
import WeeklyUsage from '../SettingsTabs/Balance/WeeklyUsage';
import { useAuthContext, useLocalize } from '~/hooks';

function useBalanceQuery() {
  const { isAuthenticated } = useAuthContext();
  const { data: startupConfig } = useGetStartupConfig();

  return useGetUserBalance({
    enabled: !!isAuthenticated && !!startupConfig?.balance?.enabled,
  });
}

function useBalance(): Partial<TBalanceResponse> {
  return useBalanceQuery().data ?? {};
}

/** Weekly tenants see their bars (percentages only); others keep the credit balance row. */
export function TokenCredits() {
  const localize = useLocalize();
  const { data, isLoading, isError } = useBalanceQuery();

  if (isLoading) {
    return (
      <p role="status" className="text-sm text-text-secondary">
        {localize('com_nav_balance_loading')}
      </p>
    );
  }
  if (isError) {
    return (
      <p role="alert" className="text-sm text-text-destructive">
        {localize('com_nav_balance_error')}
      </p>
    );
  }
  if (data?.weekly) {
    return <WeeklyUsage weekly={data.weekly} heading />;
  }
  return <TokenCreditsItem tokenCredits={data?.tokenCredits ?? 0} />;
}

export function AutoRefill() {
  const localize = useLocalize();
  const {
    autoRefillEnabled = false,
    lastRefill,
    refillAmount,
    refillIntervalUnit,
    refillIntervalValue,
  } = useBalance();

  const hasValidRefillSettings =
    lastRefill !== undefined &&
    refillAmount !== undefined &&
    refillIntervalUnit !== undefined &&
    refillIntervalValue !== undefined;

  if (!autoRefillEnabled) {
    return (
      <div className="text-sm text-text-secondary">
        {localize('com_nav_balance_auto_refill_disabled')}
      </div>
    );
  }

  if (!hasValidRefillSettings) {
    return (
      <div className="text-sm text-text-destructive">
        {localize('com_nav_balance_auto_refill_error')}
      </div>
    );
  }

  return (
    <AutoRefillSettings
      lastRefill={lastRefill}
      refillAmount={refillAmount}
      refillIntervalUnit={refillIntervalUnit}
      refillIntervalValue={refillIntervalValue}
    />
  );
}
