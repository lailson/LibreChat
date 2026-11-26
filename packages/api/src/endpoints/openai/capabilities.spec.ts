import { logger } from '@librechat/data-schemas';
import { EModelEndpoint, ReasoningEffort } from 'librechat-data-provider';
import { getOpenAIConfig } from './config';

describe('saved OpenAI parameters (canary regressions #575)', () => {
  it('normalizes nested administrator parameters using the effective model without mutating defaults', () => {
    const addParams = { model: 'gpt-5.4-mini', reasoning: { effort: 'max' }, temperature: 0.7 };
    const { llmConfig } = getOpenAIConfig(
      'test-key',
      {
        modelOptions: { model: 'gpt-4o', useResponsesApi: true },
        addParams,
      },
      EModelEndpoint.openAI,
    );
    expect(llmConfig.reasoning?.effort).toBe('xhigh');
    expect(llmConfig.temperature).toBeUndefined();
    expect(addParams.reasoning.effort).toBe('max');
    expect(addParams.temperature).toBe(0.7);
  });

  it('logs only safe parameter names', () => {
    const info = jest.spyOn(logger, 'info');
    getOpenAIConfig(
      'secret-key',
      {
        modelOptions: {
          model: 'gpt-5.4-mini',
          temperature: 0.7,
          reasoning_effort: ReasoningEffort.max,
        },
      },
      EModelEndpoint.openAI,
    );
    expect(info).toHaveBeenCalledWith('[OpenAI] Normalized unsupported model parameters', {
      parameters: expect.arrayContaining(['reasoning_effort', 'temperature']),
    });
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/secret-key|gpt-5.4-mini|0.7/);
  });

  it.each([ReasoningEffort.none, ReasoningEffort.high])(
    'respects GPT-5.4 conditional sampling with %s',
    (reasoning_effort) => {
      const { llmConfig } = getOpenAIConfig(
        'test-key',
        {
          modelOptions: {
            model: 'gpt-5.4',
            reasoning_effort,
            temperature: 0.7,
            top_p: 0.9,
            useResponsesApi: true,
          },
        },
        EModelEndpoint.openAI,
      );
      expect(llmConfig.temperature).toBe(
        reasoning_effort === ReasoningEffort.none ? 0.7 : undefined,
      );
      if (reasoning_effort === ReasoningEffort.none) expect(llmConfig).toHaveProperty('top_p', 0.9);
      else expect(llmConfig).not.toHaveProperty('top_p');
    },
  );

  it('keeps unknown models and supported efforts unchanged', () => {
    const { llmConfig } = getOpenAIConfig(
      'test-key',
      {
        modelOptions: {
          model: 'gpt-4o',
          reasoning_effort: ReasoningEffort.minimal,
          temperature: 0.7,
          useResponsesApi: true,
        },
      },
      EModelEndpoint.openAI,
    );
    expect(llmConfig.reasoning?.effort).toBe('minimal');
    expect(llmConfig.temperature).toBe(0.7);
  });
  it.each([
    ['gpt-5.4-mini', ReasoningEffort.minimal, 'low'],
    ['gpt-5.4-mini', ReasoningEffort.max, 'xhigh'],
    ['gpt-5.6-luna', ReasoningEffort.minimal, 'low'],
  ])('normalizes %s effort %s to %s', (model, reasoning_effort, expected) => {
    for (const useResponsesApi of [true, false]) {
      const { llmConfig } = getOpenAIConfig(
        'test-key',
        {
          modelOptions: { model, reasoning_effort, useResponsesApi },
        },
        EModelEndpoint.openAI,
      );
      const effort =
        llmConfig.reasoning?.effort ??
        ('reasoning_effort' in llmConfig ? llmConfig.reasoning_effort : undefined) ??
        llmConfig.modelKwargs?.reasoning_effort;
      expect(effort).toBe(expected);
    }
  });

  it.each([true, false])('drops rejected mini sampling with Responses=%s', (useResponsesApi) => {
    const modelOptions = {
      model: 'gpt-5.4-mini',
      reasoning_effort: ReasoningEffort.medium,
      temperature: 0.7,
      top_p: 0.9,
      useResponsesApi,
    };
    const { llmConfig } = getOpenAIConfig('test-key', { modelOptions }, EModelEndpoint.openAI);
    expect(llmConfig.temperature).toBeUndefined();
    expect(llmConfig).toHaveProperty('top_p', 0.9);
    expect(modelOptions.temperature).toBe(0.7);
  });
});

it.each([undefined, ReasoningEffort.none])(
  'retains mini temperature without reasoning (%s)',
  (reasoning_effort) => {
    const { llmConfig } = getOpenAIConfig(
      'test-key',
      { modelOptions: { model: 'gpt-5.4-mini', reasoning_effort, temperature: 0.7 } },
      EModelEndpoint.openAI,
    );
    expect(llmConfig.temperature).toBe(0.7);
  },
);
it('evaluates sampling after administrator drops reasoning', () => {
  const { llmConfig } = getOpenAIConfig(
    'test-key',
    {
      modelOptions: { model: 'gpt-5.4', reasoning_effort: ReasoningEffort.high, temperature: 0.7 },
      dropParams: ['reasoning_effort'],
    },
    EModelEndpoint.openAI,
  );
  expect(llmConfig.temperature).toBe(0.7);
});

it('preserves disabled reasoning on undocumented base Sol', () => {
  const { llmConfig } = getOpenAIConfig(
    'test-key',
    {
      modelOptions: {
        model: 'gpt-6-sol',
        reasoning_effort: ReasoningEffort.none,
        useResponsesApi: true,
      },
    },
    EModelEndpoint.openAI,
  );
  expect(llmConfig.reasoning?.effort).toBe('none');
});
