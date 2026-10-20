import { EModelEndpoint } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import type { ServerRequest, EndpointDbMethods } from '~/types';
import type { RecordUsageDeps } from './usage';
import type { TitleRound } from './regenerateTitle';
import { resolveTitleConfig } from '~/endpoints/titleConfig';
import { generateConversationTitle, packRounds } from './regenerateTitle';
import { recordCollectedUsage } from './usage';

jest.mock('@librechat/agents', () => ({
  ...jest.requireActual('@librechat/agents'),
  Run: { create: jest.fn(async () => ({ generateTitle: jest.fn(async () => ({ title: 'T' })) })) },
  createMetadataAggregator: jest.fn(() => ({
    handleLLMEnd: jest.fn(),
    collected: [{ usage: { prompt_tokens: 120, completion_tokens: 8 } }],
  })),
}));

jest.mock('~/endpoints/titleConfig', () => ({ resolveTitleConfig: jest.fn() }));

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
  const baseParams = {
    req: { user: { id: 'user-1' } } as unknown as ServerRequest,
    appConfig: {} as AppConfig,
    rounds,
    signal: new AbortController().signal,
    db: {} as EndpointDbMethods,
  };

  beforeEach(() => {
    (resolveTitleConfig as jest.Mock).mockResolvedValue({
      provider: 'openAI',
      clientOptions: { model: 'gpt-title-mini' },
    });
  });

  /** #66: agent conversations carry no `model`, and the controller's fallback is
   *  `conversation.model`, so the usage itself has to name the title model. */
  it('stamps the title model on the usage of a conversation without a model', async () => {
    const result = await generateConversationTitle({
      ...baseParams,
      conversation: { conversationId: 'c1', endpoint: EModelEndpoint.agents, model: undefined },
    });

    expect(result.collectedUsage).toEqual([
      { input_tokens: 120, output_tokens: 8, model: 'gpt-title-mini' },
    ]);
  });

  it('prefers the resolved title model over the conversation model', async () => {
    const result = await generateConversationTitle({
      ...baseParams,
      conversation: { conversationId: 'c1', endpoint: EModelEndpoint.openAI, model: 'gpt-big' },
    });

    expect(result.collectedUsage[0].model).toBe('gpt-title-mini');
  });

  it('records the transaction with the title model when the conversation has none', async () => {
    const spendTokens = jest.fn().mockResolvedValue(undefined);
    const { collectedUsage } = await generateConversationTitle({
      ...baseParams,
      conversation: { conversationId: 'c1', endpoint: EModelEndpoint.agents, model: undefined },
    });

    /** Mirrors `regenerateTitle.js`: the batch fallback is `conversation.model ?? undefined`. */
    await recordCollectedUsage(
      { spendTokens, spendStructuredTokens: jest.fn() } as unknown as RecordUsageDeps,
      { user: 'user-1', conversationId: 'c1', collectedUsage, context: 'title', model: undefined },
    );

    expect(spendTokens).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gpt-title-mini', context: 'title' }),
      { promptTokens: 120, completionTokens: 8 },
    );
  });
});
