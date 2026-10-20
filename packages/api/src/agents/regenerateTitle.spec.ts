import { EModelEndpoint } from 'librechat-data-provider';
import { createMetadataAggregator } from '@librechat/agents';
import type { AppConfig } from '@librechat/data-schemas';
import type { TitleRound, TitleSource } from './regenerateTitle';
import type { ServerRequest, EndpointDbMethods } from '~/types';
import type { RecordUsageDeps } from './usage';
import { generateConversationTitle, packRounds } from './regenerateTitle';
import { recordCollectedUsage } from './usage';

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

  const generate = (appConfig: AppConfig) =>
    generateConversationTitle({
      req: { user: { id: 'user-1' }, body: {}, config: appConfig } as unknown as ServerRequest,
      appConfig,
      conversation: agentConversation,
      titleSource,
      rounds,
      signal: new AbortController().signal,
      db: {} as EndpointDbMethods,
    });

  const collect = (collected: Record<string, unknown>[]) =>
    (createMetadataAggregator as jest.Mock).mockReturnValue({ handleLLMEnd: jest.fn(), collected });

  beforeEach(() => {
    collect([{ usage: { prompt_tokens: 120, completion_tokens: 8 } }]);
  });

  it("returns the agent's model for a conversation without a model", async () => {
    const result = await generate(appConfigWith({}));

    expect(result.model).toBe('chat-big');
    expect(result.collectedUsage).toEqual([{ input_tokens: 120, output_tokens: 8 }]);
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

  it('maps usage reported only as usage_metadata', async () => {
    collect([{ usage_metadata: { input_tokens: 40, output_tokens: 5 } }]);

    const result = await generate(appConfigWith({}));

    expect(result.collectedUsage).toEqual([{ input_tokens: 40, output_tokens: 5 }]);
  });

  it('records the transaction on the title model and its price card', async () => {
    const spendTokens = jest.fn().mockResolvedValue(undefined);
    const { collectedUsage, model, endpointTokenConfig } = await generate(
      appConfigWith({ titleModel: 'title-mini', tokenConfig }),
    );

    /** Mirrors the call in `regenerateTitle.js`. */
    await recordCollectedUsage(
      { spendTokens, spendStructuredTokens: jest.fn() } as unknown as RecordUsageDeps,
      {
        user: 'user-1',
        conversationId: 'c1',
        collectedUsage,
        context: 'title',
        model,
        endpointTokenConfig,
      },
    );

    expect(spendTokens).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'title-mini', context: 'title', endpointTokenConfig }),
      { promptTokens: 120, completionTokens: 8 },
    );
  });
});
