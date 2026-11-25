import {
  EModelEndpoint,
  ReasoningEffort,
  ReasoningSummary,
  Verbosity,
} from 'librechat-data-provider';
import { getOpenAIConfig } from '~/endpoints/openai/config';
import catalog from './__tests__/fixtures/catalog.json';
import { enforceAgentResponsesApi } from './routing';

// Source commit 013bc68488c725168fc25cd58bfb8de74916ff9b.
// Snapshot of labschat-ansible/ansible/inventory/group_vars/labschat_hosts/model_catalog.yml.
describe('first-party agent routing', () => {
  it.each(catalog)(
    'routes fleet model $name independently of its preferred preset',
    ({ preset }) => {
      const parameters = { useResponsesApi: false, reasoning_effort: 'none' };
      enforceAgentResponsesApi({
        model: preset.model,
        endpoint: preset.endpoint,
        provider: 'openAI',
        hasTools: true,
        parameters,
      });
      expect(parameters.useResponsesApi).toBe(
        preset.endpoint === 'openAI' &&
          (preset.model.startsWith('gpt-5.6') || preset.model.startsWith('gpt-6')),
      );
    },
  );

  it('shapes the real Responses request before configuring reasoning and verbosity', () => {
    const parameters = {
      model: 'gpt-5.6-luna',
      useResponsesApi: false,
      reasoning_effort: ReasoningEffort.high,
      reasoning_summary: ReasoningSummary.auto,
      verbosity: Verbosity.low,
    };
    enforceAgentResponsesApi({
      model: parameters.model,
      endpoint: 'openAI',
      provider: 'openAI',
      hasTools: true,
      parameters,
    });
    const { llmConfig } = getOpenAIConfig(
      'test-key',
      { modelOptions: parameters },
      EModelEndpoint.openAI,
    );
    expect(llmConfig.useResponsesApi).toBe(true);
    expect(llmConfig.reasoning).toEqual(
      expect.objectContaining({ effort: 'high', summary: 'auto' }),
    );
    expect(llmConfig.modelKwargs?.text).toEqual({ verbosity: Verbosity.low });
  });

  it.each(['custom', 'azureOpenAI', 'OpenRouter', 'Requesty'])(
    'preserves %s transport',
    (endpoint) => {
      const parameters = { useResponsesApi: false };
      enforceAgentResponsesApi({
        model: 'gpt-6-astra',
        endpoint,
        provider: 'openAI',
        hasTools: true,
        parameters,
      });
      expect(parameters.useResponsesApi).toBe(false);
    },
  );
  it('preserves requests without tools', () => {
    const parameters = { useResponsesApi: false };
    enforceAgentResponsesApi({
      model: 'gpt-5.6-luna',
      endpoint: 'openAI',
      provider: 'openAI',
      hasTools: false,
      parameters,
    });
    expect(parameters.useResponsesApi).toBe(false);
  });
});

it.each([
  { dropParams: ['useResponsesApi'] },
  {
    customParams: { defaultParamsEndpoint: EModelEndpoint.openAI, serverToolsStreaming: false },
    modelOptions: { web_search: true },
  },
])('preserves the provider route override %j', (options) => {
  const parameters = {
    model: 'gpt-5.6-luna',
    useResponsesApi: false,
    reasoning_effort: ReasoningEffort.high,
    ...options.modelOptions,
  };
  enforceAgentResponsesApi({
    model: parameters.model,
    endpoint: 'openAI',
    provider: 'openAI',
    hasTools: true,
    parameters,
  });
  const { llmConfig } = getOpenAIConfig(
    'test-key',
    { ...options, modelOptions: parameters },
    'openAI',
  );
  expect(llmConfig.useResponsesApi).not.toBe(true);
});
