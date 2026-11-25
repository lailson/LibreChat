import type { AppConfig, WeeklyResetReceipt } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { AdminWeeklyResetsDeps } from './weeklyResets';
import type { ServerRequest } from '~/types/http';
import { createAdminWeeklyResetsHandlers, parseResetRequest } from './weeklyResets';

const USER = '0123456789abcdef01234567';
const OP = '6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const receipt: WeeklyResetReceipt = {
  operationId: OP,
  userId: USER,
  bar: 'general',
  applied: true,
  actor: 'admin-id',
  reason: 'approved',
  windowStart: new Date('2026-11-21T03:00:00Z'),
  resetAt: new Date('2026-11-25T12:00:00Z'),
  resetsThisWeek: 1,
};

function response() {
  const res = { statusCode: 0, body: undefined as unknown, headers: {} as Record<string, string> };
  const api = {
    status: (code: number) => ((res.statusCode = code), api),
    json: (body: unknown) => ((res.body = body), api),
    set: (key: string, value: string) => ((res.headers[key] = value), api),
  };
  return { res, api: api as unknown as Response };
}

function handlers(over: Partial<AdminWeeklyResetsDeps> = {}) {
  return createAdminWeeklyResetsHandlers({
    getAppConfig: async () => ({}) as AppConfig,
    resetWindow: async () => ({ ok: true, value: receipt, replayed: false }),
    getWeeklyReset: async () => null,
    recordAuditEntry: jest.fn(async () => ({}) as never),
    ...over,
  });
}

const req = {
  user: { _id: 'admin-id', id: 'admin-id', email: 'a@b.c' },
  body: { operationId: OP, userId: USER, bar: 'general', reason: 'approved' },
} as unknown as ServerRequest;

describe('parseResetRequest', () => {
  it('normalizes ids and accepts an expected window', () => {
    const parsed = parseResetRequest({
      ...req.body,
      operationId: OP.toUpperCase(),
      expectedWindowStart: '2026-11-21T03:00:00.000Z',
    });
    expect(parsed).toEqual({
      ok: true,
      value: {
        operationId: OP,
        userId: USER,
        bar: 'general',
        reason: 'approved',
        expectedWindowStart: new Date('2026-11-21T03:00:00.000Z'),
      },
    });
  });

  it.each([
    [{ bar: 'extra' }, 'INVALID_BAR'],
    [{ bar: undefined }, 'INVALID_BAR'],
    [{ expectedWindowStart: 'yesterday' }, 'INVALID_REQUEST'],
    [{ reason: 'no' }, 'INVALID_REQUEST'],
    [{ actor: { name: 'no email' } }, 'INVALID_REQUEST'],
  ])('%j -> %s', (change, code) => {
    expect(parseResetRequest({ ...req.body, ...change })).toMatchObject({ ok: false, code });
  });
});

describe('createReset uncertain outcomes', () => {
  it('answers 503 OUTCOME_UNKNOWN with Retry-After when the method throws', async () => {
    const { res, api } = response();
    await handlers({
      resetWindow: async () => {
        throw new Error('db down');
      },
    }).createReset(req, api);
    expect(res.statusCode).toBe(503);
    expect(res.headers['Retry-After']).toBe('2');
    expect(res.body).toMatchObject({ code: 'OUTCOME_UNKNOWN' });
  });

  it('answers 503 when the audit entry cannot be written, so the replay writes it', async () => {
    const { res, api } = response();
    await handlers({ recordAuditEntry: async () => null }).createReset(req, api);
    expect(res.statusCode).toBe(503);
    expect(JSON.stringify(res.body)).not.toContain('approved');
  });

  it('does not leak internal error text', async () => {
    const { res, api } = response();
    await handlers({
      resetWindow: async () => {
        throw new Error('mongodb://secret-host');
      },
    }).createReset(req, api);
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });
});
