import type { TranslationKeys } from '~/hooks/useLocalize';
import { getMemoryApiErrorMessage } from './memory';

const localize = (key: TranslationKeys) => `localized:${key}`;

describe('getMemoryApiErrorMessage', () => {
  it('preserves an actionable server error', () => {
    const error = Object.assign(new Error('Request failed'), {
      response: { data: { error: 'Value exceeds the configured character limit.' } },
    });

    expect(getMemoryApiErrorMessage(error, localize)).toBe(
      'Value exceeds the configured character limit.',
    );
  });

  it('localizes the sensitive-data refusal instead of showing its code', () => {
    const error = Object.assign(new Error('Request failed'), {
      response: { data: { error: 'memory_sensitive_data', message: 'For security…' } },
    });

    expect(getMemoryApiErrorMessage(error, localize)).toBe(
      'localized:com_ui_memory_sensitive_data',
    );
  });

  it('falls back when the server does not provide an error', () => {
    expect(getMemoryApiErrorMessage(new Error('Request failed'), localize)).toBe(
      'localized:com_ui_error',
    );
  });
});
