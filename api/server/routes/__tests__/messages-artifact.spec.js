const express = require('express');
const request = require('supertest');

jest.mock('@librechat/agents', () => ({
  sleep: jest.fn(),
}));

// O router messages.js registra TODAS as rotas no load — o mock precisa cobrir
// cada handler de module-scope (conjunto espelhado de messages-subagent-thread.spec).
jest.mock('@librechat/api', () => ({
  createContentFilter: jest.fn(() => (_req, _res, next) => next()),
  unescapeLaTeX: jest.fn((value) => value),
  countTokens: jest.fn().mockResolvedValue(1),
  sendFeedbackScore: jest.fn().mockResolvedValue(undefined),
  traceIdForMessage: jest.fn((messageId) => `trace-${messageId}`),
  mergeQuotedTextForCount: jest.fn((text) => text),
  assertStoredMessageMutationAllowed: jest.fn(),
  assertChatMutationAllowed: jest.fn(),
  assertStoredMessageBranchAllowed: jest.fn(),
  mergeUserSubmittedPaths: (...lists) => [...new Set(lists.flat().filter(Boolean))],
  mergeUserSubmittedMessageFieldPaths: (...lists) => lists.flat().filter(Boolean),
  isContentFilterError: jest.fn(() => false),
  CHILD_THREAD_READ_ONLY_ERROR: 'This subagent thread is view-only.',
  isSubagentThreadWriteBlocked: jest.fn().mockResolvedValue(false),
  requireFeedbackEnabled: (req, res, next) => next(),
}));

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
}));

jest.mock('~/models', () => ({
  saveConvo: jest.fn(),
  getMessage: jest.fn(),
  saveMessage: jest.fn(),
  getMessages: jest.fn(),
  updateMessage: jest.fn(),
  deleteMessages: jest.fn(),
}));

jest.mock('~/server/services/Artifacts/update', () => ({
  findAllArtifacts: jest.fn(),
  replaceArtifactContent: jest.fn(),
}));

jest.mock('~/server/middleware/requireJwtAuth', () => (req, res, next) => next());

// rc2: o router puxa subagentThreadStore → Agents/triggers, que no load chama
// fábricas de @librechat/api ausentes no mock enxuto deste spec. O irmão
// messages-subagent-thread.spec resolve igual — corta a cadeia aqui.
jest.mock('~/server/services/Endpoints/agents/subagentThreadStore', () => ({
  isThreadActiveForOwner: jest.fn(),
}));

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) => next(),
  validateMessageReq: (req, res, next) => next(),
  configMiddleware: (req, res, next) => next(),
  sendValidationResponse: jest.fn(),
  canReadActiveJobConversation: (req, res, next) => next(),
  prepareMessageRequestValidation: (req, res, next) => next(),
}));

describe('POST /artifact/:messageId – user-edit flag', () => {
  let app;
  const { getMessage, saveMessage } = require('~/models');
  const {
    findAllArtifacts,
    replaceArtifactContent,
  } = require('~/server/services/Artifacts/update');

  const userId = 'user-1';
  const messageId = 'msg-1';

  beforeAll(() => {
    const messagesRouter = require('../messages');
    app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      req.user = { id: userId };
      next();
    });
    app.use('/api/messages', messagesRouter);
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const validBody = { index: 0, original: 'old code', updated: 'new code' };

  it('persists artifactsEdited=true when an artifact edit succeeds', async () => {
    getMessage.mockResolvedValue({
      messageId,
      conversationId: 'convo-1',
      text: ':::artifact{identifier="x" type="text/html" title="X"}\n```\nold code\n```\n:::',
    });
    findAllArtifacts.mockReturnValue([{ source: 'text', start: 0, end: 50 }]);
    replaceArtifactContent.mockReturnValue('updated message text');
    saveMessage.mockResolvedValue({
      conversationId: 'convo-1',
      content: undefined,
      text: 'updated message text',
    });

    const res = await request(app).post(`/api/messages/artifact/${messageId}`).send(validBody);

    expect(res.status).toBe(200);
    expect(saveMessage).toHaveBeenCalledTimes(1);
    expect(saveMessage.mock.calls[0][1]).toMatchObject({
      messageId,
      user: userId,
      artifactsEdited: true,
    });
  });

  it('does not flag the message when the original content is not found', async () => {
    getMessage.mockResolvedValue({
      messageId,
      conversationId: 'convo-1',
      text: 'no artifact here',
    });
    findAllArtifacts.mockReturnValue([{ source: 'text', start: 0, end: 10 }]);
    replaceArtifactContent.mockReturnValue(null);

    const res = await request(app).post(`/api/messages/artifact/${messageId}`).send(validBody);

    expect(res.status).toBe(400);
    expect(saveMessage).not.toHaveBeenCalled();
  });
});
