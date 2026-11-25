import { enforceAgentResponsesApi } from './routing';

const appConfig = {
  modelSpecs: {
    list: [{ preset: { endpoint: 'gateway', model: 'new-model', useResponsesApi: true } }],
  },
};

describe('catalog agent routing', () => {
  it('translates token limits when tools are added after provider shaping', () => {
    const kwargs = { max_completion_tokens: 256 };
    const parameters = { useResponsesApi: false, modelKwargs: kwargs };
    enforceAgentResponsesApi({
      model: 'new-model',
      endpoint: 'gateway',
      provider: 'openAI',
      hasTools: true,
      parameters,
      appConfig,
    });
    expect(parameters.modelKwargs).toEqual({ max_output_tokens: 256 });
    expect(kwargs).toEqual({ max_completion_tokens: 256 });
  });
  it.each([
    [{ reasoning_effort: 'medium' }, true],
    [{ reasoningEffort: 'high' }, true],
    [{ reasoning: { effort: 'high' } }, true],
    [{ reasoning_effort: 'none' }, false],
    [{ reasoning: { effort: 'none' } }, false],
    [{ modelKwargs: { reasoning: { effort: 'none' } } }, false],
    [{ modelKwargs: { reasoning_effort: 'none' } }, false],
  ])('uses effective reasoning %j', (reasoning, forced) => {
    const parameters = { ...reasoning, useResponsesApi: false };
    expect(
      enforceAgentResponsesApi({
        model: 'new-model',
        endpoint: 'gateway',
        provider: 'openAI',
        hasTools: true,
        parameters,
        appConfig,
      }),
    ).toBe(forced);
    expect(parameters.useResponsesApi).toBe(forced);
  });
  it.each([
    { endpoint: 'other' },
    { provider: 'anthropic' },
    { hasTools: false },
    { model: 'gpt-6-new' },
    { appConfig: undefined },
  ])('does not guess support: %j', (override) => {
    const parameters = { useResponsesApi: false };
    expect(
      enforceAgentResponsesApi({
        model: 'new-model',
        endpoint: 'gateway',
        provider: 'openAI',
        hasTools: true,
        appConfig,
        ...override,
        parameters,
      }),
    ).toBe(false);
    expect(parameters.useResponsesApi).toBe(false);
  });
});
