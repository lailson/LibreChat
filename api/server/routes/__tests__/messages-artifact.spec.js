const express = require('express');
const request = require('supertest');

jest.mock('@librechat/agents', () => ({
  sleep: jest.fn(),
}));

jest.mock('@librechat/api', () => ({
  unescapeLaTeX: jest.fn((x) => x),
  countTokens: jest.fn().mockResolvedValue(10),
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

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) => next(),
  validateMessageReq: (req, res, next) => next(),
}));

jest.mock('~/models/Conversation', () => ({
  getConvosQueried: jest.fn(),
}));

jest.mock('~/db/models', () => ({
  Message: { findOne: jest.fn(), find: jest.fn(), meiliSearch: jest.fn() },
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
