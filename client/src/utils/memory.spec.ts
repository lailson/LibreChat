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

  it.each([
    ['card', 'com_ui_memory_sensitive_card'],
    ['cpf', 'com_ui_memory_sensitive_cpf'],
    ['password', 'com_ui_memory_sensitive_password'],
  ])('names the %s category that triggered the refusal', (category, key) => {
    const error = Object.assign(new Error('Request failed'), {
      response: { data: { error: 'memory_sensitive_data', category, message: 'For security…' } },
    });

    expect(getMemoryApiErrorMessage(error, localize)).toBe(`localized:${key}`);
  });

  it('falls back to the generic refusal for an unknown category', () => {
    const error = Object.assign(new Error('Request failed'), {
      response: { data: { error: 'memory_sensitive_data', category: 'other' } },
    });

    expect(getMemoryApiErrorMessage(error, localize)).toBe(
      'localized:com_ui_memory_sensitive_data',
    );
  });

  it('localizes the conflict when the memory changed during the update', () => {
    const error = Object.assign(new Error('Request failed'), {
      response: { data: { error: 'memory_changed', message: 'The memory changed…' } },
    });

    expect(getMemoryApiErrorMessage(error, localize)).toBe('localized:com_ui_memory_changed');
  });

  it('falls back when the server does not provide an error', () => {
    expect(getMemoryApiErrorMessage(new Error('Request failed'), localize)).toBe(
      'localized:com_ui_error',
    );
  });
});
