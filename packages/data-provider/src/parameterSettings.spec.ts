import type { SettingDefinition } from './generate';
import {
  applyModelAwareDefaults,
  resolveModelParameterSettings,
  resolveDropParamsUIKeys,
  paramSettings,
} from './parameterSettings';
import { EModelEndpoint, Providers } from './types';

const googleParams = paramSettings[EModelEndpoint.google] as SettingDefinition[];
const anthropicParams = paramSettings[EModelEndpoint.anthropic] as SettingDefinition[];
const maxOut = (params: SettingDefinition[]) => params.find((p) => p.key === 'maxOutputTokens');
const maxContext = (params: SettingDefinition[]) =>
  params.find((p) => p.key === 'maxContextTokens');
const thinkingBudget = (params: SettingDefinition[]) =>
  params.find((p) => p.key === 'thinkingBudget');
const hasSetting = (params: SettingDefinition[], key: string) =>
  params.some((param) => param.key === key);

describe('OpenAI canary capabilities #575', () => {
  it.each(['', 'none', 'low', 'high'])('resolves GPT-5.4 sampling for effort %s', (effort) => {
    const settings = applyModelAwareDefaults(
      paramSettings[EModelEndpoint.openAI] as SettingDefinition[],
      EModelEndpoint.openAI,
      'gpt-5.4',
      undefined,
      effort,
    );
    expect(hasSetting(settings, 'temperature')).toBe(effort === '' || effort === 'none');
    expect(hasSetting(settings, 'top_p')).toBe(effort === '' || effort === 'none');
  });

  it.each(['gpt-5.4-nano', 'gpt-6.1-terra', 'gpt-6-astra', 'gpt-5.6-other', 'constructor'])(
    'preserves unknown sampling capabilities for %s',
    (model) => {
      const settings = applyModelAwareDefaults(
        paramSettings[EModelEndpoint.openAI] as SettingDefinition[],
        EModelEndpoint.openAI,
        model,
      );
      expect(hasSetting(settings, 'temperature')).toBe(true);
      expect(hasSetting(settings, 'top_p')).toBe(true);
    },
  );
  it.each(['gpt-6.1-sol', 'azure/gpt-6.1-sol@swedencentral'])(
    'does not offer disabled reasoning on %s',
    (model) => {
      const settings = applyModelAwareDefaults(
        paramSettings[EModelEndpoint.openAI] as SettingDefinition[],
        EModelEndpoint.openAI,
        model,
      );
      const efforts = settings.find((setting) => setting.key === 'reasoning_effort')?.options;
      expect(efforts).not.toContain('none');
      expect(efforts).not.toContain('minimal');
      expect(efforts).toContain('max');
    },
  );
  it.each(['gpt-5.4-mini', 'gpt-5.6-luna'])('filters rejected controls for %s', (model) => {
    const settings = applyModelAwareDefaults(
      paramSettings[EModelEndpoint.openAI] as SettingDefinition[],
      EModelEndpoint.openAI,
      model,
      undefined,
      'medium',
    );
    const efforts = settings.find((setting) => setting.key === 'reasoning_effort')?.options;
    expect(efforts).not.toContain('minimal');
    expect(efforts).toContain('low');
    if (model === 'gpt-5.4-mini') expect(efforts).not.toContain('max');
    expect(hasSetting(settings, 'temperature')).toBe(false);
    expect(hasSetting(settings, 'top_p')).toBe(model === 'gpt-5.4-mini');
  });
});

describe('applyModelAwareDefaults', () => {
  it('resolves the Google maxOutputTokens default for current Gemini models', () => {
    const result = applyModelAwareDefaults(googleParams, EModelEndpoint.google, 'gemini-2.5-pro');
    expect(maxOut(result)?.default).toBe(65535);
  });

  it('resolves the legacy default for older Gemini models', () => {
    const result = applyModelAwareDefaults(googleParams, EModelEndpoint.google, 'gemini-1.5-flash');
    expect(maxOut(result)?.default).toBe(8192);
  });

  it('resolves the image default for Gemini image models', () => {
    const result = applyModelAwareDefaults(
      googleParams,
      EModelEndpoint.google,
      'gemini-2.5-flash-image',
    );
    expect(maxOut(result)?.default).toBe(32768);
  });

  it('returns settings unchanged for unrelated endpoints', () => {
    const result = applyModelAwareDefaults(googleParams, EModelEndpoint.openAI, 'gemini-2.5-pro');
    expect(result).toBe(googleParams);
  });

  it('keeps prompt-cache controls for future Claude models that support caching', () => {
    const result = applyModelAwareDefaults(
      anthropicParams,
      EModelEndpoint.anthropic,
      'claude-sonnet-6',
    );

    expect(hasSetting(result, 'promptCache')).toBe(true);
    expect(hasSetting(result, 'promptCacheTtl')).toBe(true);
  });

  it('hides prompt-cache controls for Anthropic models that do not support caching', () => {
    const result = applyModelAwareDefaults(
      anthropicParams,
      EModelEndpoint.anthropic,
      'claude-3-5-sonnet-latest',
    );

    expect(hasSetting(result, 'promptCache')).toBe(false);
    expect(hasSetting(result, 'promptCacheTtl')).toBe(false);
    expect(hasSetting(result, 'temperature')).toBe(true);
  });

  it('hides unsupported thinking and sampling controls for Opus 5.5', () => {
    const result = applyModelAwareDefaults(
      anthropicParams,
      EModelEndpoint.anthropic,
      'claude-opus-5-5',
    );

    expect(hasSetting(result, 'thinking')).toBe(false);
    expect(hasSetting(result, 'thinkingBudget')).toBe(false);
    expect(hasSetting(result, 'temperature')).toBe(false);
    expect(hasSetting(result, 'topP')).toBe(false);
    expect(hasSetting(result, 'topK')).toBe(false);
    expect(hasSetting(result, 'effort')).toBe(true);
  });

  it.each(['claude-sonnet-5-5', 'claude-sonnet-5.5'])(
    'keeps the thinking toggle but hides budget and sampling controls for %s',
    (model) => {
      const result = applyModelAwareDefaults(anthropicParams, EModelEndpoint.anthropic, model);

      expect(hasSetting(result, 'thinking')).toBe(true);
      expect(result.find((setting) => setting.key === 'thinking')?.description).toBe(
        'com_endpoint_anthropic_thinking_between_tools',
      );
      expect(hasSetting(result, 'thinkingBudget')).toBe(false);
      expect(hasSetting(result, 'temperature')).toBe(false);
      expect(hasSetting(result, 'topP')).toBe(false);
      expect(hasSetting(result, 'topK')).toBe(false);
      expect(hasSetting(result, 'effort')).toBe(true);
      expect(hasSetting(result, 'thinkingDisplay')).toBe(true);
      expect(hasSetting(result, 'promptCache')).toBe(true);
    },
  );

  it('returns settings unchanged when no model is provided', () => {
    expect(applyModelAwareDefaults(googleParams, EModelEndpoint.google, '')).toBe(googleParams);
  });

  it('does not mutate the original settings', () => {
    const before = maxOut(googleParams)?.default;
    applyModelAwareDefaults(googleParams, EModelEndpoint.google, 'gemini-2.5-pro');
    expect(maxOut(googleParams)?.default).toBe(before);
  });

  it('lets a configured override applied afterward take precedence', () => {
    const modelAware = applyModelAwareDefaults(
      googleParams,
      EModelEndpoint.google,
      'gemini-2.5-pro',
    );
    const override = { ...maxOut(modelAware), default: 2048 } as SettingDefinition;
    const final = modelAware.map((p) => (p.key === 'maxOutputTokens' ? override : p));
    expect(maxOut(final)?.default).toBe(2048);
  });

  it('keeps thinkingBudget -1 as the range minimum and applies the Pro floor separately', () => {
    const result = applyModelAwareDefaults(googleParams, EModelEndpoint.google, 'gemini-2.5-pro');
    expect(thinkingBudget(result)?.range).toMatchObject({
      min: -1,
      max: 32768,
      positiveMin: 128,
    });
  });

  it('applies the Flash Lite thinking-budget floor without raising the sentinel minimum', () => {
    const result = applyModelAwareDefaults(
      googleParams,
      EModelEndpoint.google,
      'gemini-2.5-flash-lite',
    );
    expect(thinkingBudget(result)?.range).toMatchObject({
      min: -1,
      max: 24576,
      positiveMin: 512,
    });
  });

  it('applies the Flash thinking-budget ceiling and a zero positive floor', () => {
    const result = applyModelAwareDefaults(googleParams, EModelEndpoint.google, 'gemini-2.5-flash');
    expect(thinkingBudget(result)?.range).toMatchObject({
      min: -1,
      max: 24576,
      positiveMin: 0,
    });
  });
});

/**
 * The field is rendered by every endpoint, so bounds written for Gemini would
 * silently clamp a context window another provider accepts.
 */
describe('maxContextTokens bounds', () => {
  it('bounds the Google field to the documented context window', () => {
    expect(maxContext(googleParams)?.range).toEqual({ min: 10, max: 2000000, step: 1000 });
  });

  it('leaves every other endpoint unbounded', () => {
    const bounded = Object.entries(paramSettings)
      .filter(([endpoint]) => endpoint !== EModelEndpoint.google)
      .filter(([, params]) => maxContext(params as SettingDefinition[])?.range != null)
      .map(([endpoint]) => endpoint);

    expect(bounded).toEqual([]);
  });
});

describe('resolveDropParamsUIKeys', () => {
  it('aliases backend param names to their UI keys for OpenAI-compatible endpoints', () => {
    expect(
      resolveDropParamsUIKeys(
        ['maxTokens', 'topP', 'frequencyPenalty', 'presencePenalty'],
        EModelEndpoint.openAI,
      ),
    ).toEqual(new Set(['max_tokens', 'top_p', 'frequency_penalty', 'presence_penalty']));
  });

  it('aliases backend param names for azureOpenAI, custom, and openRouter endpoints', () => {
    expect(resolveDropParamsUIKeys(['maxTokens'], EModelEndpoint.azureOpenAI)).toEqual(
      new Set(['max_tokens']),
    );
    expect(resolveDropParamsUIKeys(['topP'], EModelEndpoint.custom)).toEqual(new Set(['top_p']));
    expect(resolveDropParamsUIKeys(['topP'], Providers.OPENROUTER)).toEqual(new Set(['top_p']));
  });

  it('preserves native keys for a custom endpoint overridden to anthropic/google, since their UI key already matches the backend name', () => {
    expect(resolveDropParamsUIKeys(['topP'], EModelEndpoint.anthropic)).toEqual(new Set(['topP']));
    expect(resolveDropParamsUIKeys(['topP'], EModelEndpoint.google)).toEqual(new Set(['topP']));
  });

  it('preserves native keys for bedrock endpoints', () => {
    expect(
      resolveDropParamsUIKeys(['maxTokens', 'topP'], `${EModelEndpoint.bedrock}-anthropic`),
    ).toEqual(new Set(['maxTokens', 'topP']));
  });

  it('returns an empty set when dropParams is undefined or empty', () => {
    expect(resolveDropParamsUIKeys(undefined, EModelEndpoint.openAI)).toEqual(new Set());
    expect(resolveDropParamsUIKeys([], EModelEndpoint.openAI)).toEqual(new Set());
  });
});

it('intersects administrator efforts and preserves administrator Responses defaults', () => {
  const settings = paramSettings[EModelEndpoint.openAI]!;
  const effort = settings.find((s) => s.key === 'reasoning_effort')!;
  const responses = settings.find((s) => s.key === 'useResponsesApi')!;
  const result = resolveModelParameterSettings(
    settings,
    [
      { ...effort, options: ['', 'low', 'minimal', 'max'] },
      { ...responses, default: false },
    ],
    EModelEndpoint.openAI,
    'gpt-6.1-sol',
    { 'gpt-6.1-sol': { default: true, on: true, off: false } },
  );
  expect(result.find((s) => s.key === 'reasoning_effort')?.options).toEqual(['', 'low', 'max']);
  expect(result.find((s) => s.key === 'useResponsesApi')?.default).toBe(false);
});

describe('Google thinking level capabilities #574', () => {
  const levels = (model: string, overrides: Partial<SettingDefinition>[] = []) =>
    resolveModelParameterSettings(googleParams, overrides, EModelEndpoint.google, model).find(
      (setting) => setting.key === 'thinkingLevel',
    )?.options;

  it.each(['gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-3.7-flash'])(
    'does not offer minimal on %s',
    (model) => {
      expect(levels(model)).toEqual(['', 'low', 'medium', 'high']);
    },
  );

  it('keeps minimal where the model accepts it', () => {
    expect(levels('gemini-3-flash-preview')).toContain('minimal');
  });

  it('does not let administrator definitions reintroduce minimal', () => {
    const thinkingLevel = googleParams.find((setting) => setting.key === 'thinkingLevel')!;
    expect(levels('gemini-4-carbon', [{ ...thinkingLevel, default: 'high' }])).toEqual([
      '',
      'low',
      'medium',
      'high',
    ]);
  });
});
