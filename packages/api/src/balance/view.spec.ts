import type { IBalance, BalanceConfig } from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import { createBalanceController, projectBalance } from './view';

const now = new Date('2026-11-25T15:00:00.000Z');
/** Saturday 00:00 in America/Fortaleza (UTC−3, no DST). */
const windowStart = new Date('2026-11-21T03:00:00.000Z');
const resetsAt = '2026-11-28T03:00:00.000Z';

const weekly = {
  enabled: true,
  general: 1000,
  premium: 400,
  reset: { weekday: 6, hour: 0, tz: 'America/Fortaleza' },
};

function weeklyRecord(overrides: Partial<IBalance> = {}): IBalance {
  return {
    _id: 'balance-id',
    user: 'user-id',
    tenantId: 'tenant',
    tokenCredits: 500,
    reservedCredits: 120,
    autoRefillEnabled: false,
    weeklyLimit: { general: 1000, premium: 400 },
    weekly: {
      windowStart,
      used: { general: 805, premium: 399 },
      reserved: { general: 10, premium: 0 },
      resets: [],
    },
    ...overrides,
  } as unknown as IBalance;
}

describe('projectBalance', () => {
  test('weekly response carries only percentages, reset and extra credits', () => {
    const body = projectBalance(weeklyRecord(), weekly as never, now);

    expect(body.weekly).toEqual({
      resetsAt,
      timezone: 'America/Fortaleza',
      general: { pct: 80, unavailable: false },
      premium: { pct: 99, unavailable: false },
      extra: 380,
    });
    const serialized = JSON.stringify(body);
    for (const leaked of ['weeklyLimit', 'used', 'limit', 'reserved', 'windowStart', 'resets']) {
      expect(serialized).not.toContain(`"${leaked}"`);
    }
    expect(body).not.toHaveProperty('_id');
    expect(body).not.toHaveProperty('user');
    expect(body).not.toHaveProperty('tenantId');
    expect(body).not.toHaveProperty('reservedCredits');
  });

  test('a bar with limit 0 is unavailable and a previous window counts as unused', () => {
    const body = projectBalance(
      weeklyRecord({
        weeklyLimit: { general: 1000, premium: 0 },
        weekly: {
          windowStart: new Date('2026-11-14T03:00:00.000Z'),
          used: { general: 999, premium: 5 },
          reserved: { general: 0, premium: 0 },
          resets: [],
        },
      } as Partial<IBalance>),
      weekly as never,
      now,
    );

    expect(body.weekly?.general).toEqual({ pct: 0, unavailable: false });
    expect(body.weekly?.premium).toEqual({ pct: 0, unavailable: true });
  });

  test('extra never goes negative and exhausted bars report 100', () => {
    const body = projectBalance(
      weeklyRecord({
        tokenCredits: 10,
        reservedCredits: 50,
        weekly: {
          windowStart,
          used: { general: 1500, premium: 400 },
          reserved: { general: 0, premium: 0 },
          resets: [],
        },
      } as Partial<IBalance>),
      weekly as never,
      now,
    );

    expect(body.weekly).toMatchObject({
      general: { pct: 100 },
      premium: { pct: 100 },
      extra: 0,
    });
  });

  test('without a weekly policy the legacy fields are kept and stored weekly data is hidden', () => {
    const body = projectBalance(
      weeklyRecord({
        autoRefillEnabled: true,
        refillIntervalValue: 1,
        refillIntervalUnit: 'days',
        refillAmount: 100,
        lastRefill: windowStart,
      } as Partial<IBalance>),
      undefined,
      now,
    );

    expect(body).toEqual({
      tokenCredits: 500,
      autoRefillEnabled: true,
      refillIntervalValue: 1,
      refillIntervalUnit: 'days',
      refillAmount: 100,
      lastRefill: windowStart,
    });
  });

  test('legacy response omits refill settings when auto-refill is off', () => {
    expect(projectBalance(weeklyRecord({ refillAmount: 5 } as Partial<IBalance>))).toEqual({
      tokenCredits: 500,
      autoRefillEnabled: false,
    });
  });
});

describe('createBalanceController', () => {
  function respond(locals: Record<string, unknown>) {
    const res = {
      locals,
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      sendStatus: jest.fn().mockReturnThis(),
    };
    return res as unknown as Response & typeof res;
  }
  const req = { user: { id: 'user-id' } } as unknown as Request;

  test('weekly tenants read reservations and respond with the projection', async () => {
    const findBalanceByUser = jest.fn().mockResolvedValue(weeklyRecord());
    const res = respond({
      balanceConfigEnabled: true,
      balanceConfig: { enabled: true, weekly } as BalanceConfig,
      balanceData: { tokenCredits: 1 },
    });

    await createBalanceController({ findBalanceByUser, now: () => now })(req, res);

    expect(findBalanceByUser).toHaveBeenCalledWith('user-id', { includeReservedCredits: true });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].weekly.general.pct).toBe(80);
  });

  test('tenants without weekly reuse the middleware read', async () => {
    const findBalanceByUser = jest.fn();
    const res = respond({
      balanceConfigEnabled: true,
      balanceConfig: { enabled: true },
      balanceData: weeklyRecord(),
    });

    await createBalanceController({ findBalanceByUser })(req, res);

    expect(findBalanceByUser).not.toHaveBeenCalled();
    expect(res.json.mock.calls[0][0]).toEqual({ tokenCredits: 500, autoRefillEnabled: false });
  });

  test('disabled weekly config behaves as legacy', async () => {
    const findBalanceByUser = jest.fn();
    const res = respond({
      balanceConfigEnabled: true,
      balanceConfig: { enabled: true, weekly: { enabled: false } },
      balanceData: weeklyRecord(),
    });

    await createBalanceController({ findBalanceByUser })(req, res);

    expect(res.json.mock.calls[0][0]).not.toHaveProperty('weekly');
  });

  test('balance disabled answers 204 and a missing record 404', async () => {
    const disabled = respond({ balanceConfigEnabled: false });
    await createBalanceController({ findBalanceByUser: jest.fn() })(req, disabled);
    expect(disabled.sendStatus).toHaveBeenCalledWith(204);

    const missing = respond({ balanceConfigEnabled: true });
    await createBalanceController({ findBalanceByUser: jest.fn().mockResolvedValue(null) })(
      req,
      missing,
    );
    expect(missing.status).toHaveBeenCalledWith(404);
    expect(missing.json).toHaveBeenCalledWith({ error: 'Balance not found' });
  });
});
