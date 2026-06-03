jest.mock('@librechat/api', () => ({
  isEnabled: jest.fn(() => true),
  getBalanceConfig: jest.fn(),
  recordCollectedUsage: jest.fn(),
  getTransactionsConfig: jest.fn(),
  generateConversationTitle: jest.fn(),
}));
jest.mock('~/models/spendTokens', () => ({
  spendTokens: jest.fn(),
  spendStructuredTokens: jest.fn(),
}));
jest.mock('~/models/Conversation', () => ({ getConvo: jest.fn(), saveConvo: jest.fn() }));
jest.mock('~/models/Message', () => ({ getMessages: jest.fn() }));
jest.mock('~/models/Agent', () => ({ getAgent: jest.fn() }));
jest.mock('~/cache/getLogStores', () => jest.fn(() => ({ set: jest.fn() })));
jest.mock('~/models', () => ({ getUserKey: jest.fn(), getUserKeyValues: jest.fn() }));
jest.mock('~/app/clients/BaseClient', () => ({
  /** Identity ordering: messages are already in createdAt order for these tests. */
  getMessagesForConversation: ({ messages }) => messages,
}));

const { selectRounds, getMessageText, MAX_TITLE_ROUNDS } = require('./regenerateTitle');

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
