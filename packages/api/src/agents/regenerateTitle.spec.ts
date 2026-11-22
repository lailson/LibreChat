import os from 'os';
import path from 'path';
import { mkdtempSync, writeFileSync } from 'fs';
import { logger } from '@librechat/data-schemas';
import { EModelEndpoint } from 'librechat-data-provider';
import { Run, Providers, createMetadataAggregator } from '@librechat/agents';
import type { AppConfig } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { TitleRound, TitleSource } from './regenerateTitle';
import type { ServerRequest, EndpointDbMethods } from '~/types';
import { generateConversationTitle, packRounds, sendTitleGenerationError } from './regenerateTitle';
import { InsufficientBalanceError } from '~/middleware/checkBalance';
import { DEFAULT_TITLE_PROMPT } from '~/prompts/title';

/** Only the provider call is faked; title config resolution runs for real. */
jest.mock('@librechat/agents', () => ({
  ...jest.requireActual('@librechat/agents'),
  Run: { create: jest.fn(async () => ({ generateTitle: jest.fn(async () => ({ title: 'T' })) })) },
  createMetadataAggregator: jest.fn(),
}));

const rounds: TitleRound[] = [
  { user: 'q1', assistant: 'a1' },
  { user: 'q2', assistant: 'a2' },
];

describe('packRounds', () => {
  describe('without a configured titlePromptTemplate', () => {
    it('packs the full interleaved transcript into a single {input} slot', () => {
      expect(packRounds(rounds)).toEqual({
        inputText: 'User: q1\nAI: a1\n\nUser: q2\nAI: a2',
        contentParts: [],
        titlePromptTemplate: '{input}',
      });
    });

    it('renders a single round without a trailing separator', () => {
      expect(packRounds([{ user: 'q1', assistant: 'a1' }])).toEqual({
        inputText: 'User: q1\nAI: a1',
        contentParts: [],
        titlePromptTemplate: '{input}',
      });
    });
  });

  describe('with a configured titlePromptTemplate', () => {
    it('buckets user turns into {input} and assistant turns into {output}, passing the template through', () => {
      expect(packRounds(rounds, 'Custom: {input} / {output}')).toEqual({
        inputText: 'q1\nq2',
        contentParts: [{ type: 'text', text: 'a1\na2' }],
        titlePromptTemplate: 'Custom: {input} / {output}',
      });
    });
  });
});

describe('generateConversationTitle', () => {
  const titleHost = {
    name: 'TitleHost',
    apiKey: 'test-key',
    baseURL: 'https://title.example/v1',
    models: { default: ['chat-big', 'title-mini'] },
    titleConvo: true,
  };
  const tokenConfig = { 'title-mini': { prompt: 0.5, completion: 1.5 } };

  const appConfigWith = (endpoint: Record<string, unknown>) =>
    ({ endpoints: { [EModelEndpoint.custom]: [{ ...titleHost, ...endpoint }] } }) as AppConfig;

  /** What `resolveTitleSource` derives from the agent of an agent conversation. */
  const titleSource: TitleSource = {
    endpoint: 'TitleHost',
    provider: 'TitleHost',
    model: 'chat-big',
  };

  /** #66: agent conversations carry no `model`; the controller used to bill on it. */
  const agentConversation = {
    conversationId: 'c1',
    endpoint: EModelEndpoint.agents,
    model: undefined,
  };

  const generate = (appConfig: AppConfig, source: TitleSource = titleSource) =>
    generateConversationTitle({
      req: { user: { id: 'user-1' }, body: {}, config: appConfig } as unknown as ServerRequest,
      appConfig,
      conversation: agentConversation,
      titleSource: source,
      rounds,
      signal: new AbortController().signal,
      db: {} as EndpointDbMethods,
      billing: billing(),
    });

  const billing = () => ({
    getMultiplier: jest.fn(() => 1),
    reserveBalance: jest.fn(async () => ({ reserved: false, balance: 0 })),
    renewBalanceReservation: jest.fn(async () => undefined),
    releaseBalanceReservation: jest.fn(async () => undefined),
    logViolation: jest.fn(async () => undefined),
    spendTokens: jest.fn(async (): Promise<void> => undefined),
    spendStructuredTokens: jest.fn(async () => undefined),
  });

  it('refuses exhausted credit before calling the title provider', async () => {
    const appConfig = {
      ...appConfigWith({ titleModel: 'title-mini' }),
      balance: { enabled: true },
    } as AppConfig;
    const deps = billing();
    const before = (Run.create as jest.Mock).mock.calls.length;
    await expect(
      generateConversationTitle({
        req: { user: { id: 'user-1' }, body: {}, config: appConfig } as ServerRequest,
        appConfig,
        conversation: agentConversation,
        titleSource,
        rounds,
        signal: new AbortController().signal,
        db: {} as EndpointDbMethods,
        billing: deps,
      }),
    ).rejects.toMatchObject({ name: 'InsufficientBalanceError' });
    expect((Run.create as jest.Mock).mock.calls).toHaveLength(before);
    expect(deps.reserveBalance).toHaveBeenCalledWith(
      expect.objectContaining({ user: 'user-1', amount: expect.any(Number) }),
    );
    expect(deps.getMultiplier).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'title-mini' }),
    );
  });

  it.each(['success', 'failure', 'abort'])(
    'holds credit through usage recording on %s',
    async (outcome) => {
      const appConfig = {
        ...appConfigWith({ titleModel: 'title-mini', tokenConfig }),
        balance: { enabled: true },
      } as AppConfig;
      const deps = billing();
      deps.reserveBalance.mockResolvedValue({ reserved: true, balance: 1000 });
      const controller = new AbortController();
      const events: string[] = [];
      deps.spendTokens.mockImplementation(async () => {
        events.push('spend');
      });
      deps.releaseBalanceReservation.mockImplementation(async () => {
        events.push('release');
      });
      (Run.create as jest.Mock).mockResolvedValueOnce({
        generateTitle: async () => {
          expect(deps.reserveBalance).toHaveBeenCalledTimes(1);
          expect(deps.releaseBalanceReservation).not.toHaveBeenCalled();
          if (outcome === 'abort') {
            controller.abort();
            controller.signal.throwIfAborted();
          }
          if (outcome === 'failure') {
            throw new Error('Provider unavailable');
          }
          return { title: 'Title' };
        },
      });
      const result = generateConversationTitle({
        req: { user: { id: 'user-1' }, body: {}, config: appConfig } as ServerRequest,
        appConfig,
        conversation: agentConversation,
        titleSource,
        rounds,
        signal: controller.signal,
        db: {} as EndpointDbMethods,
        billing: deps,
      });
      if (outcome === 'success') {
        await expect(result).resolves.toMatchObject({ title: 'Title' });
      } else {
        await expect(result).rejects.toThrow();
      }
      expect(deps.releaseBalanceReservation).toHaveBeenCalledTimes(1);
      expect(events).toContain('spend');
      expect(events[events.length - 1]).toBe('release');
      expect(deps.spendTokens).toHaveBeenCalledWith(
        expect.objectContaining({ context: 'title', model: 'title-mini' }),
        expect.anything(),
      );
    },
  );

  it.each([true, false])(
    'rejects missing billing explicitly with balance enabled=%s',
    async (enabled) => {
      const appConfig = { ...appConfigWith({}), balance: { enabled } } as AppConfig;
      const before = (Run.create as jest.Mock).mock.calls.length;
      try {
        // @ts-expect-error Exercise a JavaScript caller missing required billing wiring.
        await generateConversationTitle({
          req: { user: { id: 'user-1' }, body: {}, config: appConfig } as ServerRequest,
          appConfig,
          conversation: agentConversation,
          titleSource,
          rounds,
          signal: new AbortController().signal,
          db: {} as EndpointDbMethods,
        });
        throw new Error('Expected billing configuration refusal');
      } catch (error) {
        const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
        sendTitleGenerationError(error, response as unknown as Response);
        expect(response.status).toHaveBeenCalledWith(503);
        expect(response.json).toHaveBeenCalledWith({
          code: 'title_billing_unavailable',
          message: 'Title billing is unavailable',
        });
      }
      expect((Run.create as jest.Mock).mock.calls).toHaveLength(before);
    },
  );

  it.each(['sync', 'async'])(
    'preserves the title and redacts a %s billing failure',
    async (mode) => {
      const appConfig = { ...appConfigWith({}), balance: { enabled: true } } as AppConfig;
      const deps = billing();
      deps.reserveBalance.mockResolvedValue({ reserved: true, balance: 1000 });
      deps.spendTokens.mockImplementation(() => {
        if (mode === 'sync') throw new Error('private@example.com credential');
        return Promise.reject(new Error('private@example.com credential'));
      });
      const log = jest.spyOn(logger, 'error').mockImplementation(() => logger);
      await expect(
        generateConversationTitle({
          req: { user: { id: 'user-1' }, body: {}, config: appConfig } as ServerRequest,
          appConfig,
          conversation: agentConversation,
          titleSource,
          rounds,
          signal: new AbortController().signal,
          db: {} as EndpointDbMethods,
          billing: deps,
        }),
      ).resolves.toMatchObject({ title: 'T' });
      expect(deps.releaseBalanceReservation).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalled();
      expect(
        log.mock.calls
          .flat()
          .map((value) => (value instanceof Error ? value.message : JSON.stringify(value)))
          .join(' '),
      ).not.toMatch(/private@example|credential/);
    },
  );

  it('holds the reservation until asynchronous spending settles', async () => {
    const appConfig = { ...appConfigWith({}), balance: { enabled: true } } as AppConfig;
    const deps = billing();
    deps.reserveBalance.mockResolvedValue({ reserved: true, balance: 1000 });
    let finishSpend!: () => void;
    let spending!: () => void;
    const started = new Promise<void>((resolve) => {
      spending = resolve;
    });
    deps.spendTokens.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishSpend = resolve;
          spending();
        }),
    );
    const result = generateConversationTitle({
      req: { user: { id: 'user-1' }, body: {}, config: appConfig } as ServerRequest,
      appConfig,
      conversation: agentConversation,
      titleSource,
      rounds,
      signal: new AbortController().signal,
      db: {} as EndpointDbMethods,
      billing: deps,
    });
    await started;
    await new Promise((resolve) => setImmediate(resolve));
    try {
      expect(deps.releaseBalanceReservation).not.toHaveBeenCalled();
    } finally {
      finishSpend();
      await result;
    }
    expect(deps.releaseBalanceReservation).toHaveBeenCalledTimes(1);
  });

  const collect = (collected: Record<string, unknown>[]) =>
    (createMetadataAggregator as jest.Mock).mockReturnValue({ handleLLMEnd: jest.fn(), collected });

  beforeEach(() => {
    collect([{ usage: { prompt_tokens: 120, completion_tokens: 8 } }]);
  });

  it("returns the agent's model for a conversation without a model", async () => {
    const result = await generate(appConfigWith({}));

    expect(result.model).toBe('chat-big');
    expect(result.collectedUsage).toEqual([
      { input_tokens: 120, output_tokens: 8, provider: Providers.OPENAI },
    ]);
  });

  it('keeps cache details on the billed rows', async () => {
    collect([
      {
        usage_metadata: {
          input_tokens: 1000,
          output_tokens: 100,
          input_token_details: { cache_read: 800 },
        },
      },
    ]);

    const result = await generate(appConfigWith({}));

    expect(result.collectedUsage).toEqual([
      {
        input_tokens: 1000,
        output_tokens: 100,
        input_token_details: { cache_read: 800, cache_creation: undefined },
        provider: Providers.OPENAI,
      },
    ]);
  });

  it("returns the configured titleModel and its endpoint's price card", async () => {
    const result = await generate(appConfigWith({ titleModel: 'title-mini', tokenConfig }));

    expect(result.model).toBe('title-mini');
    expect(result.endpointTokenConfig).toEqual(
      expect.objectContaining({
        'title-mini': expect.objectContaining({ prompt: 0.5, completion: 1.5 }),
      }),
    );
  });

  /** `addParams` is applied after `titleModel`, so it is what the endpoint runs. */
  it('returns the addParams model over titleModel', async () => {
    const result = await generate(
      appConfigWith({ titleModel: 'title-mini', addParams: { model: 'title-forced' } }),
    );

    expect(result.model).toBe('title-forced');
  });

  /** On Azure `llmConfig.model` is the deployment, which no price table knows. */
  it('returns the requested model, not the deployment, on Azure', async () => {
    const appConfig = {
      endpoints: {
        [EModelEndpoint.azureOpenAI]: {
          modelGroupMap: { 'gpt-4o': { group: 'east' } },
          groupMap: {
            east: {
              apiKey: 'az-key',
              instanceName: 'az-instance',
              version: '2024-10-21',
              models: { 'gpt-4o': { deploymentName: 'my-gpt4o-prod' } },
            },
          },
        },
      },
    } as unknown as AppConfig;

    const result = await generate(appConfig, {
      endpoint: EModelEndpoint.azureOpenAI,
      provider: EModelEndpoint.azureOpenAI,
      model: 'gpt-4o',
    });

    expect(result.model).toBe('gpt-4o');
  });

  /** Unlike Azure, a Vertex deployment is the publisher's Claude ID, which the price
   *  table matches; the visible name may be an alias it does not know. */
  it('returns the Vertex model ID, not the visible alias, on Anthropic over Vertex', async () => {
    /** A key file is all the credential loader reads; the client is created lazily. */
    const serviceKeyFile = path.join(mkdtempSync(path.join(os.tmpdir(), 'title-')), 'key.json');
    writeFileSync(
      serviceKeyFile,
      JSON.stringify({ type: 'service_account', project_id: 'p', client_email: 'e@p.test' }),
    );
    const appConfig = {
      endpoints: {
        [EModelEndpoint.anthropic]: {
          vertexConfig: {
            serviceKeyFile,
            projectId: 'p',
            region: 'us-east5',
            models: { 'team-model': { deploymentName: 'claude-sonnet-4@20250514' } },
          },
        },
      },
    } as unknown as AppConfig;

    const result = await generate(appConfig, {
      endpoint: EModelEndpoint.anthropic,
      provider: EModelEndpoint.anthropic,
      model: 'team-model',
    });

    expect(result.model).toBe('claude-sonnet-4@20250514');
  });

  /** What the last `run.generateTitle` was called with. */
  const sentCall = async () => {
    const { results } = (Run.create as jest.Mock).mock;
    const run = await results[results.length - 1].value;
    return run.generateTitle.mock.calls[0][0];
  };
  /** The options handed to the title client (mocked here): the client builds its request
   *  body from them, so they stand in for the wire without making a request. */
  const sentOptions = async () => (await sentCall()).clientOptions;

  /** The OpenAI client runs `model ?? modelName`; with `model` dropped, `modelName` runs. */
  it('returns the addParams modelName when dropParams removes the model', async () => {
    const result = await generate(
      appConfigWith({
        titleModel: 'gpt-4o',
        addParams: { modelName: 'gpt-4o-mini' },
        dropParams: ['model'],
      }),
    );

    const sent = await sentOptions();
    expect(sent.model).toBeUndefined();
    expect(sent.modelName).toBe('gpt-4o-mini');
    expect(result.model).toBe('gpt-4o-mini');
    expect(result.model).not.toBe('gpt-4o');
  });

  /** Neither handed over: the client fills in its own default model, which nobody
   *  configured or priced and a gateway taking a model-less request may not honor, so the
   *  requested model is billed rather than under-billing on that default. */
  it('returns the requested model when dropParams removes the model and nothing replaces it', async () => {
    const result = await generate(appConfigWith({ titleModel: 'gpt-4o', dropParams: ['model'] }));

    const sent = await sentOptions();
    expect(sent.model).toBeUndefined();
    expect(sent.modelName).toBeUndefined();
    expect(result.model).toBe('gpt-4o');
  });

  /** Both handed over: the client runs `model`, so `modelName` must not be billed. */
  it('returns the model over an addParams modelName that is not what runs', async () => {
    const result = await generate(
      appConfigWith({ titleModel: 'gpt-4o', addParams: { modelName: 'gpt-4o-mini' } }),
    );

    expect((await sentOptions()).model).toBe('gpt-4o');
    expect(result.model).toBe('gpt-4o');
  });

  const serverlessConfig = (baseURL: string) =>
    ({
      endpoints: {
        [EModelEndpoint.azureOpenAI]: {
          titleModel: 'gpt-4o',
          modelGroupMap: { 'gpt-4o': { group: 'serverless' } },
          groupMap: {
            serverless: {
              apiKey: 'az-key',
              baseURL,
              version: '2024-10-21',
              serverless: true,
              addParams: { model: 'gpt-4o-mini' },
            },
          },
        },
      },
    }) as unknown as AppConfig;

  const azureSource: TitleSource = {
    endpoint: EModelEndpoint.azureOpenAI,
    provider: EModelEndpoint.azureOpenAI,
    model: 'gpt-4o',
  };

  /** Azure routes `/openai/deployments/<x>` to `<x>` and ignores the body's `model`. The
   *  deployment name is an alias no price table knows (`chat-prod` holds no model id a
   *  pattern match could land on), and it serves the requested model: bill that, as a
   *  mapped deployment bills on the classic Azure path, not `addParams.model`. */
  it('returns the requested model, not the URL deployment or addParams model, on an Azure serverless group', async () => {
    const result = await generate(
      serverlessConfig('https://serverless.example.com/openai/deployments/chat-prod'),
      azureSource,
    );

    const sent = await sentOptions();
    expect(sent.model).toBe('gpt-4o-mini');
    expect(sent.configuration.baseURL).toContain('/openai/deployments/chat-prod');
    expect(result.model).toBe('gpt-4o');
    expect(result.model).not.toBe('chat-prod');
    expect(result.model).not.toBe('gpt-4o-mini');
  });

  /** Without a deployment in the URL the body's model runs, `addParams.model` included. */
  it('returns the addParams model on an Azure serverless group without a URL deployment', async () => {
    const result = await generate(
      serverlessConfig('https://serverless.example.com/models'),
      azureSource,
    );

    expect(result.model).toBe('gpt-4o-mini');
  });

  /** First-party Responses models keep their identity in `model`, but the wire model
   *  (`modelKwargs.model`) is still the deployment mapped for the requested model. */
  it('returns the requested model for a first-party Responses model on Azure', async () => {
    const appConfig = {
      endpoints: {
        [EModelEndpoint.azureOpenAI]: {
          modelGroupMap: { 'gpt-6-sol': { group: 'east' } },
          groupMap: {
            east: {
              apiKey: 'az-key',
              instanceName: 'az-instance',
              version: '2024-10-21',
              addParams: { model: 'gpt-6-luna' },
              models: { 'gpt-6-sol': { deploymentName: 'gpt6-prod' } },
            },
          },
        },
      },
    } as unknown as AppConfig;

    const result = await generate(appConfig, {
      endpoint: EModelEndpoint.azureOpenAI,
      provider: EModelEndpoint.azureOpenAI,
      model: 'gpt-6-sol',
    });

    expect(result.model).toBe('gpt-6-sol');
  });

  /** With the opt-in the deployment is the model itself, `addParams.model` included. */
  it('returns the addParams model when Azure uses the model as deployment name', async () => {
    const previous = process.env.AZURE_USE_MODEL_AS_DEPLOYMENT_NAME;
    process.env.AZURE_USE_MODEL_AS_DEPLOYMENT_NAME = 'true';
    const appConfig = {
      endpoints: {
        [EModelEndpoint.azureOpenAI]: {
          modelGroupMap: { 'gpt-4o': { group: 'east' } },
          groupMap: {
            east: {
              apiKey: 'az-key',
              instanceName: 'az-instance',
              version: '2024-10-21',
              addParams: { model: 'gpt-4o-mini' },
              models: { 'gpt-4o': { deploymentName: 'my-gpt4o-prod' } },
            },
          },
        },
      },
    } as unknown as AppConfig;

    try {
      const result = await generate(appConfig, {
        endpoint: EModelEndpoint.azureOpenAI,
        provider: EModelEndpoint.azureOpenAI,
        model: 'gpt-4o',
      });

      expect(result.model).toBe('gpt-4o-mini');
    } finally {
      if (previous == null) {
        delete process.env.AZURE_USE_MODEL_AS_DEPLOYMENT_NAME;
      } else {
        process.env.AZURE_USE_MODEL_AS_DEPLOYMENT_NAME = previous;
      }
    }
  });

  /** `resolveTitleConfig` hands back the configured prompt as is; the auto-title
   *  leaves an unset one to the agents package, regeneration uses its own. */
  const sentPrompt = async (appConfig: AppConfig) => {
    await generate(appConfig);
    return (await sentCall()).titlePrompt;
  };

  it('sends the app default title prompt when none is configured', async () => {
    expect(await sentPrompt(appConfigWith({}))).toBe(DEFAULT_TITLE_PROMPT);
  });

  it('sends the configured title prompt', async () => {
    expect(await sentPrompt(appConfigWith({ titlePrompt: 'Mine: {convo}' }))).toBe('Mine: {convo}');
  });
});

describe('title generation error boundary', () => {
  it.each([
    [new InsufficientBalanceError({ balance: 0 }), 402, 'insufficient_quota'],
    [new Error('secret provider diagnostic'), 500, undefined],
  ])('maps %s to a safe response', (error, status, code) => {
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    sendTitleGenerationError(error, response as unknown as Response);
    expect(response.status).toHaveBeenCalledWith(status);
    expect(response.json.mock.calls[0][0].code).toBe(code);
    expect(JSON.stringify(response.json.mock.calls)).not.toContain('secret');
  });
});
