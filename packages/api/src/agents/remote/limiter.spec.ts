import express from 'express';
import request from 'supertest';
import { logger } from '@librechat/data-schemas';
import { createAgentApiUserLimiter } from './limiter';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { debug: jest.fn(), error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

describe('createAgentApiUserLimiter', () => {
  const mount = (env: NodeJS.ProcessEnv) => {
    const limiter = createAgentApiUserLimiter({ env, createStore: () => undefined });
    const app = express();
    app.use((req, _res, next) => {
      (req as express.Request & { user?: { id?: string } }).user = { id: req.get('x-user') };
      next();
    });
    app.post('/api/agents/v1/chat/completions', limiter, (_req, res) => {
      res.json({ ok: true });
    });
    return (user: string) =>
      request(app).post('/api/agents/v1/chat/completions').set('x-user', user);
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('answers past the per-user limit with an OpenAI-shaped 429', async () => {
    const send = mount({ AGENT_API_USER_MAX: '2', AGENT_API_USER_WINDOW: '1' });

    expect((await send('user-1')).status).toBe(200);
    expect((await send('user-1')).status).toBe(200);
    const limited = await send('user-1');
    const otherUser = await send('user-2');

    expect(limited.status).toBe(429);
    expect(limited.headers['content-type']).toMatch(/^application\/json/);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(limited.headers['retry-after'])).toBeLessThanOrEqual(60);
    expect(limited.body).toEqual({
      error: {
        message: 'Rate limit exceeded. Retry later.',
        type: 'rate_limit_error',
        param: null,
        code: 'rate_limit_exceeded',
      },
    });
    expect(otherUser.status).toBe(200);
  });

  it.each([
    ['unset', {}],
    ['empty', { AGENT_API_USER_MAX: '' }],
    ['zero', { AGENT_API_USER_MAX: '0' }],
    ['negative', { AGENT_API_USER_MAX: '-5' }],
    ['not a number', { AGENT_API_USER_MAX: 'forty' }],
  ])('lets every request through when the limit is %s', async (_case, env) => {
    const send = mount(env);

    for (let attempt = 0; attempt < 5; attempt++) {
      expect((await send('user-1')).status).toBe(200);
    }
  });

  it('warns once about an invalid limit and stays silent when it is unset', async () => {
    await mount({ AGENT_API_USER_MAX: 'forty' })('user-1');
    await mount({})('user-1');

    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('falls back to a one-minute window for an empty or invalid window', async () => {
    const send = mount({ AGENT_API_USER_MAX: '1', AGENT_API_USER_WINDOW: '' });

    await send('user-1');
    const limited = await send('user-1');

    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeLessThanOrEqual(60);
  });
});
