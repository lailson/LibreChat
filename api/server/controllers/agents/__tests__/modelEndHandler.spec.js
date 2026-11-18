jest.mock('@librechat/data-schemas', () => ({
  logger: { error: jest.fn(), debug: jest.fn() },
  toolCallValues: jest.requireActual('@librechat/data-schemas').toolCallValues,
}));
jest.mock('@librechat/api', () => {
  const { getModelRefusalInfo, withHostedSearchCost, extractHostedCitations } =
    jest.requireActual('@librechat/api');
  return {
    sendEvent: jest.fn(),
    emitEvent: jest.fn(),
    createToolExecuteHandler: jest.fn(),
    markSummarizationUsage: (usage) => usage,
    extractProviderCost: jest.fn(() => null),
    getModelRefusalInfo,
    withHostedSearchCost,
    extractHostedCitations,
  };
});
jest.mock('~/server/services/Files/Citations', () => ({
  processFileCitations: jest.fn(),
}));
jest.mock('~/server/services/Files/Code/process', () => ({
  processCodeOutput: jest.fn(),
  runPreviewFinalize: jest.fn(),
}));
jest.mock('~/server/services/Files/process', () => ({
  saveBase64Image: jest.fn(),
}));

const { ModelEndHandler, contextualizeModelUsage } = require('../callbacks');

const buildGraph = () => ({
  getAgentContext: () => ({
    provider: 'vertexai',
    clientOptions: { model: 'gemini-3.1-flash-lite-preview' },
  }),
});

describe('ModelEndHandler — Vertex thoughtSignature capture (issue #13006 follow-up)', () => {
  it('leaves usage usable when graph context is unavailable', () => {
    const usage = { input_tokens: 10, output_tokens: 5 };

    expect(contextualizeModelUsage(usage, undefined, undefined)).toEqual(usage);
    expect(contextualizeModelUsage(usage, undefined, null)).toEqual(usage);
  });

  it('prefers the actually invoked fallback provider and model', () => {
    const usage = { input_tokens: 10, output_tokens: 5 };
    const result = contextualizeModelUsage(
      usage,
      {
        __invoked_provider: 'anthropic',
        __invoked_model: 'claude-fallback',
      },
      {
        provider: 'bedrock',
        agentId: 'agent-1',
        clientOptions: { model: 'configured-model' },
      },
    );

    expect(result).toEqual({
      ...usage,
      provider: 'anthropic',
      model: 'claude-fallback',
      agentId: 'agent-1',
    });
  });

  it('prefers provider-reported model metadata over the invoked fallback model', () => {
    expect(
      contextualizeModelUsage(
        { input_tokens: 10, output_tokens: 5 },
        { ls_model_name: 'reported-model', __invoked_model: 'fallback-model' },
        { clientOptions: { model: 'configured-model' } },
      ).model,
    ).toBe('reported-model');
  });

  it('maps non-empty signatures onto tool_call_ids in order', async () => {
    const collectedUsage = [];
    const collectedThoughtSignatures = {};
    const handler = new ModelEndHandler(collectedUsage, collectedThoughtSignatures);

    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
          tool_calls: [
            { id: 'tc_a', name: 'a', args: {} },
            { id: 'tc_b', name: 'b', args: {} },
          ],
          additional_kwargs: { signatures: ['SIG_A', '', 'SIG_B'] },
        },
      },
      { ls_model_name: 'gemini-3.1-flash-lite-preview', user_id: 'u1' },
      buildGraph(),
    );

    expect(collectedThoughtSignatures).toEqual({ tc_a: 'SIG_A', tc_b: 'SIG_B' });
    expect(collectedUsage).toHaveLength(1);
  });

  it('accumulates per-id across multiple model_end events (multi-step tool turn)', async () => {
    const collectedUsage = [];
    const collectedThoughtSignatures = {};
    const handler = new ModelEndHandler(collectedUsage, collectedThoughtSignatures);

    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          usage_metadata: { input_tokens: 5, output_tokens: 5, total_tokens: 10 },
          tool_calls: [{ id: 'tc_step1', name: 'a', args: {} }],
          additional_kwargs: { signatures: ['SIG_step1'] },
        },
      },
      { ls_model_name: 'g', user_id: 'u' },
      buildGraph(),
    );
    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          usage_metadata: { input_tokens: 5, output_tokens: 5, total_tokens: 10 },
          tool_calls: [{ id: 'tc_step2', name: 'b', args: {} }],
          additional_kwargs: { signatures: ['SIG_step2'] },
        },
      },
      { ls_model_name: 'g', user_id: 'u' },
      buildGraph(),
    );

    expect(collectedThoughtSignatures).toEqual({
      tc_step1: 'SIG_step1',
      tc_step2: 'SIG_step2',
    });
  });

  it('is a no-op for signatures when collectedThoughtSignatures is null', async () => {
    const collectedUsage = [];
    const handler = new ModelEndHandler(collectedUsage, null);

    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          usage_metadata: { input_tokens: 5, output_tokens: 5, total_tokens: 10 },
          tool_calls: [{ id: 'tc1', name: 'a', args: {} }],
          additional_kwargs: { signatures: ['SIG'] },
        },
      },
      { ls_model_name: 'g', user_id: 'u' },
      buildGraph(),
    );

    expect(collectedUsage).toHaveLength(1);
  });

  it('does not store anything when signatures field is missing (non-Vertex providers)', async () => {
    const collectedUsage = [];
    const collectedThoughtSignatures = {};
    const handler = new ModelEndHandler(collectedUsage, collectedThoughtSignatures);

    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          usage_metadata: { input_tokens: 5, output_tokens: 5, total_tokens: 10 },
          tool_calls: [{ id: 'tc1', name: 'a', args: {} }],
          additional_kwargs: {},
        },
      },
      { ls_model_name: 'gpt-4', user_id: 'u' },
      buildGraph(),
    );

    expect(collectedThoughtSignatures).toEqual({});
  });

  it('does not store anything when tool_calls is missing', async () => {
    const collectedUsage = [];
    const collectedThoughtSignatures = {};
    const handler = new ModelEndHandler(collectedUsage, collectedThoughtSignatures);

    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          usage_metadata: { input_tokens: 5, output_tokens: 5, total_tokens: 10 },
          additional_kwargs: { signatures: ['SIG_orphan'] },
        },
      },
      { ls_model_name: 'g', user_id: 'u' },
      buildGraph(),
    );

    expect(collectedThoughtSignatures).toEqual({});
  });

  it('tags the producing agent on collected + emitted usage for per-endpoint pricing', async () => {
    const collectedUsage = [];
    const emitUsage = jest.fn();
    const handler = new ModelEndHandler(collectedUsage, null, { emitUsage });
    const graph = {
      getAgentContext: () => ({
        provider: 'openai',
        agentId: 'agent_sub',
        clientOptions: { model: 'gpt-4' },
      }),
    };

    await handler.handle(
      'on_chat_model_end',
      { output: { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } },
      { ls_model_name: 'gpt-4', run_id: 'r1', user_id: 'u1' },
      graph,
    );

    expect(collectedUsage[0].agentId).toBe('agent_sub');
    expect(collectedUsage[0].provider).toBe('openai');
    expect(collectedUsage[0].model).toBe('gpt-4');
    expect(emitUsage).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'agent_sub' }));
  });

  it('leaves usage untagged when the graph context has no agentId (single-endpoint)', async () => {
    const collectedUsage = [];
    const emitUsage = jest.fn();
    const handler = new ModelEndHandler(collectedUsage, null, { emitUsage });

    await handler.handle(
      'on_chat_model_end',
      { output: { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } },
      { ls_model_name: 'gemini-3.1-flash-lite-preview', run_id: 'r1', user_id: 'u1' },
      buildGraph(),
    );

    expect(collectedUsage[0].agentId).toBeUndefined();
    expect(emitUsage).toHaveBeenCalledWith(expect.objectContaining({ agentId: undefined }));
  });

  it('tags the provider-reported cost on collected usage', async () => {
    const { extractProviderCost } = require('@librechat/api');
    extractProviderCost.mockReturnValueOnce({
      cost: 0.012,
      provider: 'openrouter',
      generationId: 'gen-abc',
    });
    const collectedUsage = [];
    const responseMetadata = { id: 'gen-abc', usage: { cost: 0.012 } };
    const handler = new ModelEndHandler(collectedUsage, null, { emitUsage: jest.fn() });

    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
          response_metadata: responseMetadata,
        },
      },
      { ls_model_name: 'gpt-4', run_id: 'r1', user_id: 'u1' },
      { getAgentContext: () => ({ provider: 'openrouter', clientOptions: { model: 'gpt-4' } }) },
    );

    /* This fixture carries the id inside response_metadata (the extractor reads it
       there); the third argument is output.id, absent here. */
    expect(extractProviderCost).toHaveBeenCalledWith(responseMetadata, 'openrouter', undefined);
    expect(collectedUsage[0]).toMatchObject({
      provider_cost: 0.012,
      provider_name: 'openrouter',
      provider_generation_id: 'gen-abc',
    });
  });

  it('attaches the provider cost exactly once when the final result re-enters as another chunk', async () => {
    const { extractProviderCost } = require('@librechat/api');
    extractProviderCost.mockReturnValue({
      cost: 0.012,
      provider: 'openrouter',
      generationId: 'gen-abc',
    });
    /* same run_id AND same generation id: the re-entering trailer shape */
    const collectedUsage = [];
    const chunk = {
      output: {
        usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
        response_metadata: { id: 'gen-abc', usage: { cost: 0.012 } },
      },
    };
    const handler = new ModelEndHandler(collectedUsage, null, { emitUsage: jest.fn() });
    const agentContext = {
      getAgentContext: () => ({ provider: 'openrouter', clientOptions: { model: 'gpt-4' } }),
    };

    await handler.handle(
      'on_chat_model_end',
      chunk,
      { ls_model_name: 'gpt-4', run_id: 'r1', user_id: 'u1' },
      agentContext,
    );
    await handler.handle(
      'on_chat_model_end',
      chunk,
      { ls_model_name: 'gpt-4', run_id: 'r1', user_id: 'u1' },
      agentContext,
    );

    const tagged = collectedUsage.filter((row) => row.provider_cost != null);
    expect(tagged).toHaveLength(1);
    expect(tagged[0]).toMatchObject({ provider_cost: 0.012, provider_generation_id: 'gen-abc' });
    /** The repeat keeps the id without a cost, so the cost event skips it instead of
     *  re-pricing it from the table. */
    expect(collectedUsage).toHaveLength(2);
    expect(collectedUsage[1]).toMatchObject({ provider_generation_id: 'gen-abc' });
    expect(collectedUsage[1]).not.toHaveProperty('provider_cost');
  });

  it('keeps attaching costs on later calls of the same turn (distinct generation ids)', async () => {
    const { extractProviderCost } = require('@librechat/api');
    extractProviderCost.mockImplementation((_meta, _provider) => ({
      cost: 0.005,
      provider: 'openrouter',
      generationId: `gen-${Math.random()}`,
    }));
    const collectedUsage = [];
    const handler = new ModelEndHandler(collectedUsage, null, { emitUsage: jest.fn() });
    const agentContext = {
      getAgentContext: () => ({ provider: 'openrouter', clientOptions: { model: 'gpt-4' } }),
    };
    const mk = (runId) => ({
      output: {
        usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        response_metadata: { id: runId, usage: { cost: 0.005 } },
      },
    });

    await handler.handle(
      'on_chat_model_end',
      mk('run-a'),
      { ls_model_name: 'gpt-4', run_id: 'run-a', user_id: 'u1' },
      agentContext,
    );
    await handler.handle(
      'on_chat_model_end',
      mk('run-b'),
      { ls_model_name: 'gpt-4', run_id: 'run-b', user_id: 'u1' },
      agentContext,
    );

    const tagged = collectedUsage.filter((row) => row.provider_cost != null);
    expect(tagged).toHaveLength(2);
  });

  it('throws when collectedUsage is not an array (existing contract)', () => {
    expect(() => new ModelEndHandler(null)).toThrow('collectedUsage must be an array');
  });
});

describe('ModelEndHandler — provider-hosted search cost', () => {
  const handle = async (output, agentContext, metadata = { user_id: 'u1', run_id: 'r1' }) => {
    const collectedUsage = [];
    const handler = new ModelEndHandler(collectedUsage);
    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          ...output,
        },
      },
      metadata,
      { getAgentContext: () => agentContext },
    );
    return collectedUsage;
  };

  it('prices Grok searches at the xai rate from the served model', async () => {
    const usage = await handle(
      { response_metadata: { output: [{ type: 'web_search_call', status: 'completed' }] } },
      {
        provider: 'openai',
        clientOptions: { model: 'grok-4.3', configuration: { baseURL: 'https://api.x.ai/v1' } },
      },
    );
    expect(usage[0].search_cost).toBe(5000);
  });

  it('prices an OpenAI fallback behind a Grok primary at the openai rate', async () => {
    const usage = await handle(
      { response_metadata: { output: [{ type: 'web_search_call', status: 'completed' }] } },
      {
        provider: 'openai',
        clientOptions: { model: 'grok-4.3', configuration: { baseURL: 'https://api.x.ai/v1' } },
      },
      { user_id: 'u1', run_id: 'r1', __invoked_model: 'gpt-5' },
    );
    expect(usage[0].search_cost).toBe(10000);
  });

  it('prices Gemini grounding by the model that served the call', async () => {
    const usage = await handle(
      {
        response_metadata: {
          grounding_metadata: {
            webSearchQueries: ['q1', 'q2'],
            groundingChunks: [{ web: { uri: 'https://a' } }],
          },
        },
      },
      { provider: 'vertexai', clientOptions: { model: 'gemini-3.7-flash' } },
      { user_id: 'u1', run_id: 'r1', ls_model_name: 'gemini-3.7-flash' },
    );
    expect(usage[0].search_cost).toBe(28000);
  });

  it('prices Anthropic searches from the result blocks', async () => {
    const usage = await handle(
      {
        content: [
          { type: 'server_tool_use', name: 'web_search' },
          { type: 'web_search_tool_result', content: [{ type: 'web_search_result' }] },
        ],
        response_metadata: { usage: { server_tool_use: { web_search_requests: 0 } } },
      },
      { provider: 'anthropic', clientOptions: { model: 'claude-haiku-4-5' } },
    );
    expect(usage[0].search_cost).toBe(10000);
  });

  it('bills the fallback that actually ran, not the configured provider', async () => {
    const usage = await handle(
      {
        content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result' }] }],
      },
      { provider: 'vertexai', clientOptions: { model: 'gemini-3.7-flash' } },
      { user_id: 'u1', run_id: 'r1', __invoked_provider: 'anthropic' },
    );
    expect(usage[0].search_cost).toBe(10000);
  });

  it('leaves calls without a search untouched', async () => {
    const usage = await handle(
      { response_metadata: {} },
      { provider: 'openai', clientOptions: { model: 'gpt-5' } },
    );
    expect(usage[0].search_cost).toBeUndefined();
  });
});
