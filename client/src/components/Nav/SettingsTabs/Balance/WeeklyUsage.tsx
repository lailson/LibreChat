import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Progress, InfoHoverCard, ESide } from '@librechat/client';
import type { TWeeklyBalanceView, TWeeklyBarView, WeeklyBar } from 'librechat-data-provider';
import type { ProgressTone } from '@librechat/client';
import type { WeeklyBarStatus } from './weekly';
import type { TranslationKeys } from '~/hooks';
import { formatDailyReset, formatWeeklyReset, weeklyBarStatus } from './weekly';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

const barLabels: Record<WeeklyBar, TranslationKeys> = {
  general: 'com_nav_weekly_general',
  premium: 'com_nav_weekly_premium',
};

const statusCopy: Partial<Record<WeeklyBarStatus, TranslationKeys>> = {
  warning: 'com_nav_weekly_warning',
  critical: 'com_nav_weekly_critical',
  exhausted: 'com_nav_weekly_exhausted',
  unavailable: 'com_nav_weekly_unavailable_hint',
};

const statusTone: Record<WeeklyBarStatus, ProgressTone> = {
  ok: 'default',
  warning: 'warning',
  critical: 'error',
  exhausted: 'error',
  unavailable: 'default',
};

const statusText: Partial<Record<WeeklyBarStatus, string>> = {
  warning: 'text-status-warning',
  critical: 'text-status-error',
  exhausted: 'text-status-error',
};

function WeeklyBarRow({
  bar,
  view,
  extra,
  timezone,
}: {
  bar: WeeklyBar;
  view: TWeeklyBarView;
  extra: number;
  timezone: string;
}) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const status = weeklyBarStatus(view);
  const name = localize(barLabels[bar]);
  const labelId = useId();
  const daily = view.window === 'day' && view.resetsAt != null;
  /** General requests continue on extra credits once the bar is full; premium never does. */
  const onExtra = status === 'exhausted' && bar === 'general' && extra > 0;
  const extraCopy: TranslationKeys = daily
    ? 'com_nav_daily_extra_in_use'
    : 'com_nav_weekly_extra_in_use';
  const hint = onExtra ? extraCopy : statusCopy[status];
  const tone: WeeklyBarStatus = onExtra ? 'warning' : status;

  return (
    <div role="group" aria-labelledby={labelId} className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <span id={labelId} className="font-medium text-text-primary">
          {name}
        </span>
        <span className={cn('tabular-nums text-text-secondary', statusText[tone])}>
          {view.unavailable
            ? localize('com_nav_weekly_unavailable')
            : localize('com_nav_weekly_pct', { 0: view.pct })}
        </span>
      </div>
      {view.unavailable ? null : (
        <Progress
          value={view.pct}
          tone={statusTone[tone]}
          aria-label={localize(daily ? 'com_nav_daily_bar_label' : 'com_nav_weekly_bar_label', {
            0: name,
          })}
        />
      )}
      {daily ? (
        <p className="text-xs text-text-secondary">
          {localize('com_nav_daily_resets', {
            0: formatDailyReset(view.resetsAt!, timezone, i18n?.language),
          })}
        </p>
      ) : null}
      {hint ? (
        <p className={cn('text-xs text-text-secondary', statusText[tone])}>{localize(hint)}</p>
      ) : null}
    </div>
  );
}

export default function WeeklyUsage({
  weekly,
  heading = false,
}: {
  weekly: TWeeklyBalanceView;
  /** Settings shows a titled panel; the account menu shows only the bars. */
  heading?: boolean;
}) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const resets = formatWeeklyReset(weekly.resetsAt, weekly.timezone, i18n?.language);
  /** Bars without their own (daily) reset follow the week; name them when the other is daily. */
  const weeklyBars = (['general', 'premium'] as const).filter(
    (bar) => weekly[bar].window !== 'day',
  );
  const anyDaily = weeklyBars.length < 2;
  let footer: string | null = localize('com_nav_weekly_resets', { 0: resets });
  if (weeklyBars.length === 0) {
    footer = null;
  } else if (anyDaily) {
    footer = localize('com_nav_weekly_bar_resets', {
      0: localize(barLabels[weeklyBars[0]]),
      1: resets,
    });
  }

  return (
    <div className="flex flex-col gap-3 text-sm">
      {heading ? (
        <div className="flex items-center gap-2">
          <h4 className="font-semibold text-text-primary">
            {localize(anyDaily ? 'com_nav_limits_title' : 'com_nav_weekly_title')}
          </h4>
          <InfoHoverCard
            side={ESide.Bottom}
            text={localize(anyDaily ? 'com_nav_limits_info' : 'com_nav_weekly_info')}
          />
        </div>
      ) : null}
      <WeeklyBarRow
        bar="general"
        view={weekly.general}
        extra={weekly.extra}
        timezone={weekly.timezone}
      />
      <WeeklyBarRow
        bar="premium"
        view={weekly.premium}
        extra={weekly.extra}
        timezone={weekly.timezone}
      />
      {footer != null ? <p className="text-xs text-text-secondary">{footer}</p> : null}
      {weekly.extra > 0 ? (
        <p className="text-xs text-text-secondary">
          {localize('com_nav_weekly_extra', {
            0: new Intl.NumberFormat(i18n?.language).format(Math.floor(weekly.extra)),
          })}
        </p>
      ) : null}
    </div>
  );
}
