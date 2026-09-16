import { EModelEndpoint } from 'librechat-data-provider';
import type { EndpointTokenConfig } from '~/types';
import { getModelMaxTokens, getModelMaxOutputTokens } from './tokens';

describe('getModelMaxTokens partial-override fallback', () => {
  const partialOverride: EndpointTokenConfig = {
    'custom-model': { prompt: 1, completion: 2, context: 32000, output: 4096 },
  };

  it('returns undefined for non-string model values from JavaScript consumers', () => {
    for (const model of [undefined, null, 123]) {
      expect(getModelMaxTokens(model as unknown as string)).toBeUndefined();
    }
  });

  it('uses the override for a listed model', () => {
    expect(getModelMaxTokens('custom-model', EModelEndpoint.openAI, partialOverride)).toBe(32000);
  });

  it('falls back to the built-in map for a model absent from a partial override', () => {
    const fallback = getModelMaxTokens('gpt-4o', EModelEndpoint.openAI, partialOverride);
    const builtin = getModelMaxTokens('gpt-4o', EModelEndpoint.openAI);
    expect(fallback).toBe(builtin);
    expect(fallback).toBeGreaterThan(100000);
  });
});

describe('future Claude context windows', () => {
  // Corte da travessia: claude-sonnet-6/opus-6 não têm preço nem janela no
  // fork — adotar o perfil 1M exigiria entrada de pricing fantasma (paridade).

  it('keeps the safe Claude fallback for unsupported model families', () => {
    expect(getModelMaxTokens('claude-haiku-4', EModelEndpoint.anthropic)).toBe(100000);
  });
});

describe('getModelMaxOutputTokens partial-override fallback', () => {
  const partialOverride: EndpointTokenConfig = {
    'custom-model': { prompt: 1, completion: 2, context: 32000, output: 4096 },
  };

  it('falls back to the built-in map for a model absent from a partial override', () => {
    const fallback = getModelMaxOutputTokens('gpt-4o', EModelEndpoint.openAI, partialOverride);
    const builtin = getModelMaxOutputTokens('gpt-4o', EModelEndpoint.openAI);
    expect(fallback).toBe(builtin);
    expect(fallback).toBeGreaterThan(0);
  });
});

describe('gpt-5.6 tiers', () => {
  it('resolves 1.05M context and 128K output for every tier and the sol alias', () => {
    for (const model of ['gpt-5.6', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna']) {
      expect(getModelMaxTokens(model, EModelEndpoint.openAI)).toBe(1050000);
      expect(getModelMaxOutputTokens(model, EModelEndpoint.openAI)).toBe(128000);
    }
  });

  it('matches the longest tier key over the shorter gpt-5 pattern', () => {
    expect(getModelMaxTokens('openai/gpt-5.6-terra-2026-07-09', EModelEndpoint.openAI)).toBe(
      1050000,
    );
    expect(getModelMaxTokens('gpt-5', EModelEndpoint.openAI)).toBe(400000);
  });
});

describe('Gemini 3.7 Flash', () => {
  it('resolves the 1,048,576-token context window', () => {
    expect(getModelMaxTokens('gemini-3.7-flash', EModelEndpoint.google)).toBe(1048576);
  });

  it('matches the longest key over the shorter gemini-3 pattern for aliases', () => {
    expect(getModelMaxTokens('models/gemini-3.7-flash-latest', EModelEndpoint.google)).toBe(
      1048576,
    );
    expect(getModelMaxTokens('gemini-3', EModelEndpoint.google)).toBe(1000000);
  });
});

describe('Gemini 3.8 Flash', () => {
  it('resolves the 1,048,576-token context window', () => {
    expect(getModelMaxTokens('gemini-3.8-flash', EModelEndpoint.google)).toBe(1048576);
  });

  it('matches the longest key over the shorter gemini-3 pattern for aliases', () => {
    expect(getModelMaxTokens('models/gemini-3.8-flash-latest', EModelEndpoint.google)).toBe(
      1048576,
    );
  });
});

// Travessia 0.8.8-rc2: linhas do catálogo upstream sem janela/preço no fork
// foram aparadas (mesma régua da parity.spec). Servidos no fork ficaram.
describe('newer windows for existing families', () => {
  it.each([
    ['z-ai/glm-5.2', 1048576],
    ['kimi-k2.7-code', 262144],
  ])('resolves %s to %i tokens', (model, expected) => {
    expect(getModelMaxTokens(model, EModelEndpoint.openAI)).toBe(expected);
  });
});

describe('vendor-prefixed model ids', () => {
  // Travessia: trava o strip de vendor-prefix do RESOLVER upstream (moonshotai/kimi-k2
  // → kimi-k2), não portado — sem modelo moonshot/kimi servido no fork.

  it('still resolves prefixed ids whose model segment alone has no match', () => {
    expect(getModelMaxTokens('moonshot/v1-8k', EModelEndpoint.openAI)).toBe(
      getModelMaxTokens('moonshot', EModelEndpoint.openAI),
    );
  });

  it('keeps a vendor-keyed override entry over a bare one', () => {
    const config: EndpointTokenConfig = {
      'openrouter/foo': { prompt: 1, completion: 2, context: 900000, output: 1 },
      foo: { prompt: 1, completion: 2, context: 1000, output: 1 },
    };
    expect(getModelMaxTokens('openrouter/foo', EModelEndpoint.custom, config)).toBe(900000);
    expect(getModelMaxTokens('openrouter/foo-latest', EModelEndpoint.custom, config)).toBe(900000);
    expect(getModelMaxTokens('other/foo-latest', EModelEndpoint.custom, config)).toBe(1000);
  });

  it('leaves dot-separated bedrock ids alone', () => {
    expect(getModelMaxTokens('moonshot.kimi-k2-thinking', EModelEndpoint.bedrock)).toBe(262144);
    expect(getModelMaxTokens('us.anthropic.claude-3-5-sonnet-20241022-v2:0')).toBe(200000);
  });
});
