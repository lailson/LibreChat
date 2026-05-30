import type { TranslationKeys } from '~/hooks/useLocalize';

interface GreetingTemplate {
  key: TranslationKeys;
  /** Resolve `key` by current part of day instead of using it verbatim. */
  timeOfDay?: boolean;
  /** Only eligible when this value is available for interpolation. */
  requires?: 'name' | 'app';
}

const TIME_OF_DAY_KEYS: Record<'morning' | 'afternoon' | 'evening' | 'night', TranslationKeys> = {
  morning: 'com_ui_greeting_morning',
  afternoon: 'com_ui_greeting_afternoon',
  evening: 'com_ui_greeting_evening',
  night: 'com_ui_greeting_night',
};

const GREETINGS: GreetingTemplate[] = [
  { key: 'com_ui_greeting_morning', timeOfDay: true, requires: 'name' },
  { key: 'com_ui_greeting_on_your_mind', requires: 'name' },
  { key: 'com_ui_greeting_where_begin', requires: 'name' },
  { key: 'com_ui_greeting_ready', requires: 'name' },
  { key: 'com_ui_greeting_lets_build', requires: 'name' },
  { key: 'com_ui_greeting_good_to_see', requires: 'name' },
  { key: 'com_ui_greeting_back_again', requires: 'name' },
  { key: 'com_ui_greeting_whats_next', requires: 'name' },
  { key: 'com_ui_greeting_dive_in', requires: 'name' },
  { key: 'com_ui_greeting_great_to_have', requires: 'name' },
  { key: 'com_ui_greeting_lets_get_started', requires: 'name' },
  { key: 'com_ui_greeting_question', requires: 'name' },
  { key: 'com_ui_greeting_how_help', requires: 'app' },
  { key: 'com_ui_greeting_ask_anything', requires: 'app' },
  { key: 'com_ui_greeting_explore', requires: 'app' },
  { key: 'com_ui_greeting_here_for_you', requires: 'app' },
  { key: 'com_ui_greeting_what_build' },
  { key: 'com_ui_greeting_curious' },
];

export function partOfDay(hours: number): keyof typeof TIME_OF_DAY_KEYS {
  if (hours < 5) {
    return 'night';
  }
  if (hours < 12) {
    return 'morning';
  }
  if (hours < 17) {
    return 'afternoon';
  }
  return 'evening';
}

export interface GreetingResult {
  key: TranslationKeys;
  values: { name?: string; app?: string };
}

/**
 * Picks one greeting at random from the curated pool. The time-of-day entry is
 * resolved against the current hour, the same as the standalone greeting it
 * replaces. Templates that need a user name or app title are skipped when those
 * values are missing.
 */
export function selectGreeting({
  firstName,
  app,
  now,
}: {
  firstName?: string;
  app?: string;
  now: Date;
}): GreetingResult {
  const hasName = firstName != null && firstName.length > 0;
  const hasApp = app != null && app.length > 0;

  const eligible = GREETINGS.filter((greeting) => {
    if (greeting.requires === 'name') {
      return hasName;
    }
    if (greeting.requires === 'app') {
      return hasApp;
    }
    return true;
  });

  const choice = eligible[Math.floor(Math.random() * eligible.length)];
  const key = choice.timeOfDay ? TIME_OF_DAY_KEYS[partOfDay(now.getHours())] : choice.key;

  return { key, values: { name: firstName, app } };
}
