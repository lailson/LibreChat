import { EModelEndpoint, ReasoningEffort } from 'librechat-data-provider';
import { getOpenAIConfig } from './config';

describe('saved OpenAI parameters (canary regressions #575)', () => {
  it.each([
    ['gpt-5.4-mini', ReasoningEffort.minimal, 'low'],
    ['gpt-5.4-mini', ReasoningEffort.max, 'xhigh'],
    ['gpt-5.6-luna', ReasoningEffort.minimal, 'low'],
  ])('normalizes %s effort %s to %s', (model, reasoning_effort, expected) => {
    for (const useResponsesApi of [true, false]) {
      const { llmConfig } = getOpenAIConfig('test-key', {
        modelOptions: { model, reasoning_effort, useResponsesApi },
      }, EModelEndpoint.openAI);
      const effort = llmConfig.reasoning?.effort ?? llmConfig.reasoning_effort ??
        llmConfig.modelKwargs?.reasoning_effort;
      expect(effort).toBe(expected);
    }
  });

  it.each([true, false])('drops rejected mini sampling with Responses=%s', (useResponsesApi) => {
    const modelOptions = { model: 'gpt-5.4-mini', temperature: 0.7, top_p: 0.9, useResponsesApi };
    const { llmConfig } = getOpenAIConfig('test-key', { modelOptions }, EModelEndpoint.openAI);
    expect(llmConfig.temperature).toBeUndefined();
    expect(llmConfig.topP).toBe(0.9);
    expect(modelOptions.temperature).toBe(0.7);
  });
});
