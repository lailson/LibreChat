jest.mock('@librechat/agents', () => ({
  ...jest.requireActual('@librechat/agents'),
  Run: {
    create: jest.fn(async () => ({ generateTitle: async () => ({ title: 'Generated title' }) })),
  },
  createMetadataAggregator: () => ({
    handleLLMEnd: jest.fn(),
    collected: [{ usage: { prompt_tokens: 120, completion_tokens: 8 } }],
  }),
}));
jest.mock('@librechat/api', () => ({
  isEnabled: jest.fn(() => true),
  getBalanceConfig: jest.fn(),
  recordCollectedUsage: jest.fn(),
  createConfiguredEventEmitter: jest.fn(),
  getTransactionsConfig: jest.fn(),
  generateConversationTitle: jest.fn(),
  sendTitleGenerationError: jest.fn(),
}));
jest.mock('~/cache', () => ({ logViolation: jest.fn() }));
jest.mock('~/cache/getLogStores', () => jest.fn(() => ({ set: jest.fn() })));
jest.mock('~/models', () => ({
  getUserKey: jest.fn(),
  getUserKeyValues: jest.fn(),
  getAgent: jest.fn(),
  getConvo: jest.fn(),
  saveConvo: jest.fn(),
  getMessages: jest.fn(),
  spendTokens: jest.fn(),
  spendStructuredTokens: jest.fn(),
  getMultiplier: jest.fn(() => 1),
  reserveBalance: jest.fn(async () => ({ reserved: true, balance: 1000 })),
  renewBalanceReservation: jest.fn(async () => undefined),
  releaseBalanceReservation: jest.fn(async () => undefined),
}));
jest.mock('~/app/clients/BaseClient', () => ({
  /** Identity ordering: messages are already in createdAt order for these tests. */
  getMessagesForConversation: ({ messages }) => messages,
}));

const { generateConversationTitle, recordCollectedUsage } = require('@librechat/api');
const { getAgent, getConvo, getMessages } = require('~/models');
const regenerateTitle = require('./regenerateTitle');
const { selectRounds, getMessageText, MAX_TITLE_ROUNDS } = regenerateTitle;

const userMsg = (messageId, text) => ({ messageId, isCreatedByUser: true, text });
const aiMsg = (messageId, content) => ({ messageId, isCreatedByUser: false, ...content });

describe('regenerateTitle helpers', () => {
  describe('getMessageText', () => {
    it('returns trimmed text when present', () => {
      expect(getMessageText({ text: '  hi  ' })).toBe('hi');
    });

    it('joins text content parts when text is empty', () => {
      const message = {
        text: '',
        content: [
          { type: 'text', text: 'first' },
          { type: 'tool_call', input: 'ignored' },
          { type: 'text', text: 'second' },
        ],
      };
      expect(getMessageText(message)).toBe('first\nsecond');
    });

    it('returns empty string when no text or content', () => {
      expect(getMessageText({})).toBe('');
    });

    it('excludes think-type content parts (only text parts kept)', () => {
      const message = {
        text: '',
        content: [
          { type: 'think', think: 'reasoning' },
          { type: 'text', text: 'the answer' },
        ],
      };
      expect(getMessageText(message)).toBe('the answer');
    });
  });

  describe('selectRounds', () => {
    it('pairs user + assistant messages into rounds', () => {
      const messages = [
        userMsg('1', 'q1'),
        aiMsg('2', { text: 'a1' }),
        userMsg('3', 'q2'),
        aiMsg('4', { content: [{ type: 'text', text: 'a2' }] }),
      ];
      expect(selectRounds(messages, MAX_TITLE_ROUNDS)).toEqual([
        { user: 'q1', assistant: 'a1' },
        { user: 'q2', assistant: 'a2' },
      ]);
    });

    it('caps the number of rounds at the limit', () => {
      const messages = [];
      for (let i = 0; i < 5; i++) {
        messages.push(userMsg(`u${i}`, `q${i}`));
        messages.push(aiMsg(`a${i}`, { text: `a${i}` }));
      }
      const rounds = selectRounds(messages, MAX_TITLE_ROUNDS);
      expect(rounds).toHaveLength(MAX_TITLE_ROUNDS);
      expect(rounds[2]).toEqual({ user: 'q2', assistant: 'a2' });
    });

    it('skips assistant messages with no text', () => {
      const messages = [userMsg('1', 'q1'), aiMsg('2', { text: '' }), aiMsg('3', { text: 'a1' })];
      expect(selectRounds(messages, MAX_TITLE_ROUNDS)).toEqual([{ user: 'q1', assistant: 'a1' }]);
    });

    it('returns empty array when there are no messages', () => {
      expect(selectRounds([], MAX_TITLE_ROUNDS)).toEqual([]);
    });

    it('returns empty array when there is no assistant reply', () => {
      expect(selectRounds([userMsg('1', 'q1')], MAX_TITLE_ROUNDS)).toEqual([]);
    });
  });
});

describe('regenerateTitle', () => {
  const res = () => {
    const r = {};
    r.status = jest.fn(() => r);
    r.json = jest.fn(() => r);
    return r;
  };

  /** #66: an agent conversation stores no `model`; the title must not be billed on it. */
  it('supplies billing dependencies to the title service', async () => {
    const endpointTokenConfig = { 'title-mini': { prompt: 0.5, completion: 1.5 } };
    getConvo.mockResolvedValue({ conversationId: 'c1', endpoint: 'agents', agent_id: 'a1' });
    getAgent.mockResolvedValue({ id: 'a1', provider: 'TitleHost', model: 'chat-big' });
    getMessages.mockResolvedValue([userMsg('1', 'q1'), aiMsg('2', { text: 'a1' })]);
    generateConversationTitle.mockResolvedValue({
      title: 'T',
      collectedUsage: [{ input_tokens: 120, output_tokens: 8 }],
      model: 'title-mini',
      endpointTokenConfig,
    });
    recordCollectedUsage.mockResolvedValue(undefined);

    const response = res();
    await regenerateTitle(
      { user: { id: 'u1' }, body: { arg: { conversationId: 'c1' } } },
      response,
    );

    expect(response.status).toHaveBeenCalledWith(200);
    expect(generateConversationTitle).toHaveBeenCalledWith(
      expect.objectContaining({
        billing: expect.objectContaining({
          spendTokens: expect.any(Function),
          logViolation: expect.any(Function),
        }),
      }),
    );
  });
});

describe('title generation billing failure through the controller', () => {
  afterEach(() => jest.restoreAllMocks());
  it('saves the generated title, returns 200, and releases after a spending failure', async () => {
    const real = jest.requireActual('@librechat/api');
    // The bundled dynamic encoding import cannot run inside CJS Jest; use the real encoder.
    const { Tokenizer } = require('ai-tokenizer');
    const encoder = new Tokenizer(require('ai-tokenizer/encoding/o200k_base'));
    jest
      .spyOn(real.Tokenizer, 'createExactTokenCounter')
      .mockResolvedValue((text) => encoder.count(text));
    generateConversationTitle.mockImplementation(real.generateConversationTitle);
    require('@librechat/api').sendTitleGenerationError.mockImplementation(
      real.sendTitleGenerationError,
    );
    const db = require('~/models');
    db.spendTokens.mockImplementation(() => {
      throw new Error('private billing detail');
    });
    getConvo.mockResolvedValue({ conversationId: 'c1', endpoint: 'TitleHost', model: 'chat-big' });
    getMessages.mockResolvedValue([userMsg('1', 'q1'), aiMsg('2', { text: 'a1' })]);
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await regenerateTitle(
      {
        user: { id: 'u1' },
        body: { arg: { conversationId: 'c1' } },
        config: {
          balance: { enabled: true },
          endpoints: {
            custom: [
              {
                name: 'TitleHost',
                apiKey: 'test-key',
                baseURL: 'https://title.example/v1',
                models: { default: ['chat-big'] },
              },
            ],
          },
        },
      },
      response,
    );
    expect(db.saveConvo).toHaveBeenCalledWith(
      expect.anything(),
      { conversationId: 'c1', title: 'Generated title' },
      expect.anything(),
    );
    expect(response.status).toHaveBeenCalledWith(200);
    expect(response.json).toHaveBeenCalledWith({ title: 'Generated title' });
    expect(db.releaseBalanceReservation).toHaveBeenCalledTimes(1);
  });
});
