import { useTranslation } from 'react-i18next';
import type { ErrorRendererProps, JsonValue } from './parts';
import type { TranslationKeys } from '~/hooks';
import {
  ErrorBody,
  ErrorDetails,
  formatCredits,
  formatNumber,
  readNumber,
  readString,
} from './parts';
import { formatDailyReset, formatWeeklyReset } from '~/components/Nav/SettingsTabs/Balance/weekly';
import { useLocalize } from '~/hooks';

type GenerationRow = {
  model: string;
  promptTokens: string;
  completionTokens: string;
};

function readGeneration(generation: JsonValue): GenerationRow | null {
  if (typeof generation !== 'object' || generation === null || Array.isArray(generation)) {
    return null;
  }

  const model = readString(generation, 'model');
  const promptTokens = readNumber(generation, 'promptTokens');
  const completionTokens = readNumber(generation, 'completionTokens');

  if (model == null && promptTokens == null && completionTokens == null) {
    return null;
  }

  const availableTokens = [
    promptTokens != null ? formatNumber(promptTokens) : null,
    completionTokens != null ? formatNumber(completionTokens) : null,
  ].filter((token): token is string => token != null);

  return {
    model: model ?? availableTokens.join(', '),
    promptTokens: promptTokens != null ? formatNumber(promptTokens) : '—',
    completionTokens: completionTokens != null ? formatNumber(completionTokens) : '—',
  };
}

const weeklyCopy: Record<string, TranslationKeys> = {
  general: 'com_error_weekly_general',
  premium: 'com_error_weekly_premium',
};

/** The exhausted bar belongs to a subagent, handoff or chain agent, not to the chosen one. */
const connectedWeeklyCopy: Record<string, TranslationKeys> = {
  general: 'com_error_weekly_general_connected',
  premium: 'com_error_weekly_premium_connected',
};

const dailyCopy: Record<string, TranslationKeys> = {
  general: 'com_error_daily_general',
  premium: 'com_error_daily_premium',
};

const connectedDailyCopy: Record<string, TranslationKeys> = {
  general: 'com_error_daily_general_connected',
  premium: 'com_error_daily_premium_connected',
};

type WeeklyRefusal = {
  copy: TranslationKeys;
  resetsAt?: string;
  timezone?: string;
  daily?: boolean;
};

/**
 * Any `weekly` object marks a weekly refusal: `{bar, resetsAt, timezone}` names the exhausted
 * bar (`connected: true` when an agent the chosen one invokes needs it), and anything else (no bar, malformed values) gets generic weekly copy, never credits.
 */
function readWeekly(json: ErrorRendererProps['json']): WeeklyRefusal | null {
  const weekly = json.weekly;
  if (typeof weekly !== 'object' || weekly === null || Array.isArray(weekly)) {
    return null;
  }
  const bar = readString(weekly, 'bar');
  const resetsAt = readString(weekly, 'resetsAt');
  const known = bar != null && Object.prototype.hasOwnProperty.call(weeklyCopy, bar);
  if (!known || resetsAt == null || Number.isNaN(new Date(resetsAt).getTime())) {
    return { copy: 'com_error_weekly_generic' };
  }
  /** `window: 'day'` marks a bar that turns daily; its reset is a time of day, not a weekday. */
  const daily = weekly.window === 'day';
  const connected = weekly.connected === true;
  const [plain, viaAgent] = daily
    ? [dailyCopy, connectedDailyCopy]
    : [weeklyCopy, connectedWeeklyCopy];
  return {
    copy: (connected ? viaAgent : plain)[bar],
    resetsAt,
    timezone: readString(weekly, 'timezone'),
    daily,
  };
}

export default function BalanceError({ json }: ErrorRendererProps) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const weekly = readWeekly(json);
  const balance = readNumber(json, 'balance');
  const tokenCost = readNumber(json, 'tokenCost');
  const promptTokens = readNumber(json, 'promptTokens');
  const generations = Array.isArray(json.generations)
    ? json.generations.map(readGeneration).filter((row): row is GenerationRow => row != null)
    : [];

  if (weekly) {
    const resets =
      weekly.resetsAt != null
        ? (weekly.daily ? formatDailyReset : formatWeeklyReset)(
            weekly.resetsAt,
            weekly.timezone ?? '',
            i18n?.language,
          )
        : undefined;
    return (
      <ErrorBody>
        <p>{resets != null ? localize(weekly.copy, { 0: resets }) : localize(weekly.copy)}</p>
      </ErrorBody>
    );
  }

  const summary =
    tokenCost != null && balance != null
      ? localize('com_error_token_balance', {
          0: formatCredits(tokenCost),
          1: formatCredits(balance),
        })
      : localize('com_error_limit_reached');

  return (
    <ErrorBody>
      <p>{summary}</p>
      {promptTokens != null ? (
        <p className="text-text-secondary">
          {localize('com_error_token_balance_prompt', { 0: formatNumber(promptTokens) })}
        </p>
      ) : null}
      {generations.length > 0 ? (
        <ErrorDetails label={localize('com_error_token_balance_generations')}>
          <ul className="list-none space-y-0.5">
            {generations.map((generation, index) => (
              <li key={index}>
                {localize('com_error_token_balance_generation', {
                  0: generation.model,
                  1: generation.promptTokens,
                  2: generation.completionTokens,
                })}
              </li>
            ))}
          </ul>
        </ErrorDetails>
      ) : null}
    </ErrorBody>
  );
}
