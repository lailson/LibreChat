const express = require('express');
const request = require('supertest');

const mockAgentApiUserLimiter = jest.fn((_req, _res, next) => next());
const mockCheckAgentPermission = jest.fn((_req, _res, next) => next());
const mockRespond = (_req, res) => res.status(200).json({ ok: true });
const mockChatCompletion = jest.fn(mockRespond);
const mockCreateResponse = jest.fn(mockRespond);
const mockEnqueueEvent = jest.fn((_req, res) => res.status(202).json({ id: 'trigger-1' }));

jest.mock('@librechat/api', () => ({
  createAgentEventBindingHandlers: () => ({
    register: jest.fn(),
    resolve: (_req, _res, next) => next(),
  }),
  createAgentTriggerIngressHandlers: () => ({
    enqueueEvent: mockEnqueueEvent,
    getEvent: jest.fn(),
  }),
  createMessageFilterPii: () => (_req, _res, next) => next(),
}));

jest.mock('~/models', () => ({}));

jest.mock('~/server/services/Agents/triggers', () => ({
  enqueueAgentTrigger: jest.fn(),
  getAgentTriggerDeliveryStatus: jest.fn(),
}));

jest.mock('~/server/controllers/agents/openai', () => ({
  OpenAIChatCompletionController: mockChatCompletion,
  ListModelsController: mockRespond,
  GetModelController: mockRespond,
}));

jest.mock('~/server/controllers/agents/responses', () => ({
  createResponse: mockCreateResponse,
  getResponse: mockRespond,
  listModels: mockRespond,
}));

jest.mock('~/server/middleware', () => ({
  agentApiUserLimiter: (...args) => mockAgentApiUserLimiter(...args),
  agentEventUserLimiter: (_req, _res, next) => next(),
  configMiddleware: (_req, _res, next) => next(),
}));

jest.mock('../middleware', () => ({
  preAuthTenantMiddleware: (_req, _res, next) => next(),
  requireRemoteAgentAuth: (req, _res, next) => {
    req.user = { id: 'user-1' };
    next();
  },
  checkRemoteAgentsFeature: (_req, _res, next) => next(),
  checkAgentPermission: (...args) => mockCheckAgentPermission(...args),
  checkAgentTriggerPermission: (_req, _res, next) => next(),
}));

const openai = require('../openai');
const responses = require('../responses');

describe('Remote agent execution rate limit', () => {
  const app = express();
  app.use(express.json());
  app.use('/api/agents/v1/responses', responses);
  app.use('/api/agents/v1', openai);

  const limited = (_req, res) => res.status(429).json({ error: { code: 'rate_limit_exceeded' } });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    ['/api/agents/v1/chat/completions', mockChatCompletion],
    ['/api/agents/v1/responses', mockCreateResponse],
  ])('limits %s per authenticated user before authorization', async (path, controller) => {
    mockAgentApiUserLimiter.mockImplementationOnce(limited);

    const response = await request(app).post(path).send({ model: 'agent-1' });

    expect(response.status).toBe(429);
    expect(mockAgentApiUserLimiter.mock.calls[0][0].user).toEqual({ id: 'user-1' });
    expect(mockCheckAgentPermission).not.toHaveBeenCalled();
    expect(controller).not.toHaveBeenCalled();
  });

  it.each([
    ['/api/agents/v1/chat/completions', mockChatCompletion],
    ['/api/agents/v1/responses', mockCreateResponse],
  ])('passes %s through to the controller under the limit', async (path, controller) => {
    const response = await request(app).post(path).send({ model: 'agent-1' });

    expect(response.status).toBe(200);
    expect(mockAgentApiUserLimiter).toHaveBeenCalledTimes(1);
    expect(controller).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['get', '/api/agents/v1/models'],
    ['get', '/api/agents/v1/responses/models'],
    ['post', '/api/agents/v1/events'],
  ])('leaves %s %s outside the execution bucket', async (method, path) => {
    const response = await request(app)
      [method](path)
      .send({ target: { agentId: 'agent-1' } });

    expect(response.status).toBeLessThan(300);
    expect(mockAgentApiUserLimiter).not.toHaveBeenCalled();
  });
});
