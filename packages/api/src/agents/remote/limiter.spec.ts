import express from 'express';
import request from 'supertest';
import { mergeConfigOverrides } from '@librechat/data-schemas';
import type { AppConfig, IConfig } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types/http';
import {
  positiveLimit,
  createAgentRateLimiter,
  createAgentApiUserLimiter,
  getAgentApiRequestsPerMinute,
} from './limiter';

describe('positiveLimit', () => {
  it.each([
    [40, 40],
    ['40', 40],
    [undefined, undefined],
    ['', undefined],
    ['  ', undefined],
    [0, undefined],
    [-5, undefined],
    ['forty', undefined],
    [Number.POSITIVE_INFINITY, undefined],
  ])('reads %p as %p', (value, expected) => {
    expect(positiveLimit(value)).toBe(expected);
  });
});

describe('getAgentApiRequestsPerMinute', () => {
  const base = {
    config: { version: '1.0', rateLimits: { agentApi: { requestsPerMinute: 100 } } },
  } as unknown as AppConfig;
  const tenantOverride = (overrides: Record<string, unknown>) =>
    ({
      _id: 'tenant-config',
      principalType: 'role',
      principalId: 'role-1',
      principalModel: 'Role',
      priority: 10,
      overrides,
      isActive: true,
      configVersion: 1,
    }) as unknown as IConfig;

  it('reads the base YAML limit', () => {
    expect(getAgentApiRequestsPerMinute(base)).toBe(100);
  });

  it('lets a tenant override merged by mergeConfigOverrides win over the base', () => {
    const merged = mergeConfigOverrides(base, [
      tenantOverride({ rateLimits: { agentApi: { requestsPerMinute: 5 } } }),
    ]);

    expect(getAgentApiRequestsPerMinute(merged)).toBe(5);
  });

  it('keeps the base limit when a tenant overrides another rate limit only', () => {
    const merged = mergeConfigOverrides(base, [
      tenantOverride({ rateLimits: { agentEvents: { userMax: 10 } } }),
    ]);

    expect(getAgentApiRequestsPerMinute(merged)).toBe(100);
  });

  it('applies a tenant limit with no base setting', () => {
    const merged = mergeConfigOverrides({ config: { version: '1.0' } } as unknown as AppConfig, [
      tenantOverride({ rateLimits: { agentApi: { requestsPerMinute: 3 } } }),
    ]);

    expect(getAgentApiRequestsPerMinute(merged)).toBe(3);
    expect(getAgentApiRequestsPerMinute(undefined)).toBeUndefined();
  });
});

describe('createAgentApiUserLimiter', () => {
  /** One limiter per app, built before any request, as the route module does at startup. */
  const mount = () => {
    const limiter = createAgentApiUserLimiter();
    const app = express();
    app.use((req, _res, next) => {
      const limit = req.get('x-limit');
      Object.assign(req as ServerRequest, {
        user: { id: req.get('x-user'), tenantId: req.get('x-tenant') },
        config: {
          config: { rateLimits: limit == null ? {} : { agentApi: { requestsPerMinute: +limit } } },
        },
      });
      next();
    });
    app.post('/api/agents/v1/chat/completions', limiter, (_req, res) => {
      res.json({ ok: true });
    });
    return (user: string, limit?: number, tenant = 'tenant-a') => {
      const call = request(app)
        .post('/api/agents/v1/chat/completions')
        .set('x-user', user)
        .set('x-tenant', tenant);
      return limit == null ? call : call.set('x-limit', String(limit));
    };
  };

  it('answers past the tenant limit with an OpenAI-shaped 429', async () => {
    const send = mount();

    expect((await send('user-1', 2)).status).toBe(200);
    expect((await send('user-1', 2)).status).toBe(200);
    const limited = await send('user-1', 2);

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
  });

  it('counts each user within their tenant', async () => {
    const send = mount();

    await send('user-1', 1);
    expect((await send('user-1', 1)).status).toBe(429);
    expect((await send('user-2', 1)).status).toBe(200);
    expect((await send('user-1', 1, 'tenant-b')).status).toBe(200);
  });

  it('lets every request through, uncounted, for a tenant without the setting', async () => {
    const send = mount();

    for (let attempt = 0; attempt < 5; attempt++) {
      expect((await send('user-1')).status).toBe(200);
    }
    expect((await send('user-1', 1)).status).toBe(200);
    expect((await send('user-1', 1)).status).toBe(429);
  });

  it('reads the limit on every request, so a config change applies without a restart', async () => {
    const send = mount();

    await send('user-1', 1);
    expect((await send('user-1', 1)).status).toBe(429);
    expect((await send('user-1', 5)).status).toBe(200);
  });
});

describe('createAgentRateLimiter', () => {
  it('sends the caller body verbatim', async () => {
    const body = { error: { code: 'agent_event_rate_limited', message: 'Too many events.' } };
    const app = express();
    app.post(
      '/events',
      createAgentRateLimiter({ windowMs: 60_000, max: () => 1, keyGenerator: () => 'k', body }),
      (_req, res) => {
        res.json({ ok: true });
      },
    );

    await request(app).post('/events');
    const limited = await request(app).post('/events');

    expect(limited.status).toBe(429);
    expect(limited.body).toEqual(body);
  });
});
