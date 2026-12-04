import type { AppConfig, IBalance } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { AdminWeeklyBar, AdminWeeklyUsageDeps } from './weeklyUsage';
import type { ServerRequest } from '~/types/http';
import { adminBar, createAdminWeeklyUsageHandlers } from './weeklyUsage';
import { createAppConfigService } from '../app/service';

const USER = '0123456789abcdef01234567';
/** Saturday 2026-11-28 00:00 America/Fortaleza (UTC-3, no DST). */
const WINDOW = new Date('2026-11-28T03:00:00.000Z');
const NOW = new Date('2026-12-02T15:00:00.000Z');
const NEXT = new Date('2026-12-05T03:00:00.000Z');

const weekly = { enabled: true, general: 1000, premium: 200 };

function config(balance: Record<string, unknown>): AppConfig {
  return { balance } as unknown as AppConfig;
}

function record(over: Partial<IBalance> = {}): IBalance {
  return {
    tokenCredits: 500,
    reservedCredits: 100,
    weekly: {
      windowStart: WINDOW,
      used: { general: 600, premium: 250 },
      reserved: { general: 50, premium: 0 },
      resets: [],
    },
    weeklyLimit: { general: 1000, premium: 200 },
    ...over,
  } as unknown as IBalance;
}

function response() {
  const res = { statusCode: 0, body: undefined as unknown };
  const api = {
    status: (code: number) => ((res.statusCode = code), api),
    json: (body: unknown) => ((res.body = body), api),
  };
  return { res, api: api as unknown as Response };
}

function handlers(over: Partial<AdminWeeklyUsageDeps> = {}) {
  return createAdminWeeklyUsageHandlers({
    getAppConfig: jest.fn(async () => config({ enabled: true, weekly })),
    getUserById: jest.fn(async () => ({ role: 'USER' })),
    findBalanceByUser: jest.fn(async () => record()),
    findBalanceGroupNames: jest.fn(async () => []),
    now: () => NOW,
    ...over,
  });
}

function request(userId: string = USER, tenantId?: string): ServerRequest {
  return {
    params: { userId },
    user: { id: 'admin', _id: 'admin', ...(tenantId ? { tenantId } : {}) },
  } as unknown as ServerRequest;
}

/** The union flattened for assertions: every state's fields, optional. */
type Body = {
  code?: string;
  state?: string;
  window?: Record<string, unknown>;
  limits?: Record<string, unknown>;
  bars: Record<'general' | 'premium', AdminWeeklyBar>;
  extra?: unknown;
};

async function call(h: ReturnType<typeof handlers>, req = request()) {
  const { res, api } = response();
  await h.getUsage(req, api);
  return res as { statusCode: number; body: Body };
}

describe('adminBar', () => {
  it('keeps settled usage and reservations apart and floors the percentages', () => {
    expect(adminBar({ used: 333, reserved: 0, limit: 1000 })).toEqual({
      used: 333,
      reserved: 0,
      limit: 1000,
      taken: 333,
      pctUsed: 33,
      pctTaken: 33,
      excess: 0,
      unavailable: false,
    });
    expect(adminBar({ used: 600, reserved: 50, limit: 1000 })).toMatchObject({
      pctUsed: 60,
      pctTaken: 65,
      taken: 650,
    });
  });

  it('reports excess without clamping at 100', () => {
    expect(adminBar({ used: 250, reserved: 10, limit: 200 })).toMatchObject({
      pctUsed: 125,
      pctTaken: 130,
      excess: 60,
    });
  });

  it('marks a zero limit unavailable with no percentages', () => {
    expect(adminBar({ used: 0, reserved: 0, limit: 0 })).toEqual({
      used: 0,
      reserved: 0,
      limit: 0,
      taken: 0,
      pctUsed: null,
      pctTaken: null,
      excess: 0,
      unavailable: true,
    });
    expect(adminBar({ used: 5, reserved: 0, limit: 0 })).toMatchObject({
      excess: 5,
      unavailable: true,
    });
  });

  it('treats zero usage as zero percent, not unavailable', () => {
    expect(adminBar({ used: 0, reserved: 0, limit: 10 })).toMatchObject({
      pctUsed: 0,
      pctTaken: 0,
      unavailable: false,
    });
  });
});

describe('GET /api/admin/weekly-usage/:userId', () => {
  it('rejects an id that is not an ObjectId before reading anything', async () => {
    const getUserById = jest.fn();
    const res = await call(handlers({ getUserById }), request('not-an-id'));
    expect(res.statusCode).toBe(400);
    expect(res.body.code).toBe('INVALID_REQUEST');
    expect(getUserById).not.toHaveBeenCalled();
  });

  it('answers 404 for a missing user', async () => {
    const res = await call(handlers({ getUserById: jest.fn(async () => null) }));
    expect(res).toMatchObject({ statusCode: 404, body: { code: 'USER_NOT_FOUND' } });
  });

  it("answers 404 for another tenant's user and reads no balance", async () => {
    const findBalanceByUser = jest.fn();
    const h = handlers({
      getUserById: jest.fn(async () => ({ role: 'USER', tenantId: 'tenant-b' })),
      findBalanceByUser,
    });
    expect((await call(h, request(USER, 'tenant-a'))).statusCode).toBe(404);
    expect((await call(h, request(USER))).statusCode).toBe(404);
    expect(findBalanceByUser).not.toHaveBeenCalled();
  });

  it('allows the same tenant', async () => {
    const h = handlers({ getUserById: jest.fn(async () => ({ role: 'USER', tenantId: 't' })) });
    expect((await call(h, request(USER, 't'))).statusCode).toBe(200);
  });

  it('resolves the policy for the target user, not the caller', async () => {
    const getAppConfig = jest.fn(async () => config({ enabled: true, weekly }));
    const h = handlers({
      getAppConfig,
      getUserById: jest.fn(async () => ({ role: 'VIP', idOnTheSource: 'ext-1' })),
    });
    await call(h, request(USER.toUpperCase()));
    expect(getAppConfig).toHaveBeenCalledWith({
      role: 'VIP',
      userId: USER,
      idOnTheSource: 'ext-1',
      tenantId: undefined,
      failClosed: true,
      skipRuntimeAugmentation: true,
    });
  });

  /**
   * The real config service falls back to the base config when the principals or the
   * override lookup fails. For this read that fallback would present the base policy
   * (possibly "balance disabled") as the target's effective one: it must fail instead.
   */
  it.each(['principals', 'overrides'])(
    'fails closed when the %s lookup of the effective policy fails',
    async (stage) => {
      const store = new Map<string, unknown>();
      const down = async () => {
        throw new Error('synthetic unavailable');
      };
      const service = createAppConfigService({
        loadBaseConfig: async () => config({ enabled: false }),
        setCachedTools: async () => undefined,
        getCache: () =>
          ({
            get: async (k: string) => store.get(k),
            set: async (k: string, v: unknown) => void store.set(k, v),
            delete: async (k: string) => store.delete(k),
          }) as never,
        cacheKeys: { APP_CONFIG: 'weekly-usage-spec' },
        getUserPrincipals:
          stage === 'principals'
            ? down
            : async () => [{ principalType: 'user', principalId: USER }] as never,
        getApplicableConfigs: stage === 'overrides' ? down : async () => [],
      } as never);
      const findBalanceByUser = jest.fn(async () => record());
      const res = await call(handlers({ getAppConfig: service.getAppConfig, findBalanceByUser }));
      expect(res.statusCode).toBe(500);
      expect(res.body).toEqual({ code: 'READ_FAILED', error: 'Failed to read the weekly usage' });
      expect(findBalanceByUser).not.toHaveBeenCalled();
    },
  );

  it('distinguishes balance disabled from weekly disabled', async () => {
    const off = await call(handlers({ getAppConfig: async () => config({ enabled: false }) }));
    expect(off.body).toEqual({ version: 1, userId: USER, state: 'balance_disabled' });
    const noWeekly = await call(
      handlers({ getAppConfig: async () => config({ enabled: true, weekly: { enabled: false } }) }),
    );
    expect(noWeekly.body).toEqual({ version: 1, userId: USER, state: 'weekly_disabled' });
  });

  it('reads live holds and never writes', async () => {
    const findBalanceByUser = jest.fn(async () => record());
    await call(handlers({ findBalanceByUser }));
    expect(findBalanceByUser).toHaveBeenCalledWith(USER, { includeReservedCredits: true });
  });

  it('returns window, bars, extra and the snapshot as limit source', async () => {
    const res = await call(handlers());
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      version: 1,
      userId: USER,
      state: 'ok',
      window: {
        timezone: 'America/Fortaleza',
        weekday: 6,
        hour: 0,
        windowStart: WINDOW.toISOString(),
        resetsAt: NEXT.toISOString(),
        recordedWindowStart: WINDOW.toISOString(),
        rolledOver: false,
      },
      limits: {
        source: 'snapshot',
        current: { general: 1000, premium: 200 },
        snapshotStale: false,
      },
      bars: {
        general: {
          used: 600,
          reserved: 50,
          limit: 1000,
          taken: 650,
          pctUsed: 60,
          pctTaken: 65,
          excess: 0,
          unavailable: false,
        },
        premium: {
          used: 250,
          reserved: 0,
          limit: 200,
          taken: 250,
          pctUsed: 125,
          pctTaken: 125,
          excess: 50,
          unavailable: false,
        },
      },
      extra: { available: 400, appliesTo: 'general' },
    });
  });

  it('counts an older stored window as zero after rollover, reservations included', async () => {
    const old = new Date('2026-11-21T03:00:00.000Z');
    const res = await call(
      handlers({
        findBalanceByUser: async () =>
          record({
            weekly: {
              windowStart: old,
              used: { general: 900, premium: 199 },
              reserved: { general: 10, premium: 10 },
              resets: [],
            },
          } as Partial<IBalance>),
      }),
    );
    expect(res.body.window).toMatchObject({
      recordedWindowStart: old.toISOString(),
      rolledOver: true,
    });
    expect(res.body.bars.general).toMatchObject({ used: 0, reserved: 0, pctTaken: 0 });
    expect(res.body.bars.premium).toMatchObject({ used: 0, reserved: 0, pctTaken: 0 });
  });

  it('honors a configured reset day, hour and timezone across DST', async () => {
    /** Monday 09:00 New York; the window opens in EDT and resets in EST (DST ends 2026-11-01). */
    const policyNY = { ...weekly, reset: { weekday: 1, hour: 9, tz: 'America/New_York' } };
    const res = await call(
      handlers({
        getAppConfig: async () => config({ enabled: true, weekly: policyNY }),
        findBalanceByUser: async () => record({ weekly: undefined } as Partial<IBalance>),
        now: () => new Date('2026-10-30T12:00:00.000Z'),
      }),
    );
    expect(res.body.window).toMatchObject({
      timezone: 'America/New_York',
      weekday: 1,
      hour: 9,
      windowStart: '2026-10-26T13:00:00.000Z',
      resetsAt: '2026-11-02T14:00:00.000Z',
      recordedWindowStart: null,
      rolledOver: false,
    });
    expect(res.body.bars.general).toMatchObject({ used: 0, reserved: 0 });
  });

  it('falls back to the policy base limit when the record has no snapshot', async () => {
    const res = await call(
      handlers({
        findBalanceByUser: async () => record({ weeklyLimit: undefined } as Partial<IBalance>),
      }),
    );
    expect(res.body.limits).toMatchObject({ source: 'policy', snapshotStale: null });
    expect(res.body.bars.general.limit).toBe(1000);
  });

  it('resolves group limits by the largest override and flags a stale snapshot', async () => {
    const findBalanceGroupNames = jest.fn(async () => ['vip', 'other']);
    const res = await call(
      handlers({
        getAppConfig: async () =>
          config({
            enabled: true,
            weekly: {
              ...weekly,
              groups: {
                vip: { general: 5000, premium: 100 },
                other: { general: 10, premium: 400 },
              },
            },
          }),
        getUserById: jest.fn(async () => ({ role: 'USER', idOnTheSource: 'ext-9' })),
        findBalanceGroupNames,
      }),
    );
    expect(findBalanceGroupNames).toHaveBeenCalledWith('ext-9', undefined);
    expect(res.body.limits).toEqual({
      source: 'snapshot',
      current: { general: 5000, premium: 400 },
      snapshotStale: true,
    });
    /** Admission still uses the snapshot until the user's next request syncs it. */
    expect(res.body.bars.general.limit).toBe(1000);
  });

  it('reports a failed group lookup as unknown, never as zero', async () => {
    const res = await call(
      handlers({
        getAppConfig: async () =>
          config({
            enabled: true,
            weekly: { ...weekly, groups: { vip: { general: 9, premium: 9 } } },
          }),
        findBalanceGroupNames: async () => {
          throw new Error('db down');
        },
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.limits).toEqual({
      source: 'snapshot',
      current: null,
      currentError: 'GROUPS_UNAVAILABLE',
      snapshotStale: null,
    });
  });

  it('reports a user without a balance record explicitly', async () => {
    const res = await call(handlers({ findBalanceByUser: async () => null }));
    expect(res.body).toMatchObject({ state: 'no_balance', limits: { source: 'policy' } });
    expect(res.body.bars).toBeUndefined();
  });

  it('never reports negative extra credits', async () => {
    const res = await call(
      handlers({
        findBalanceByUser: async () => record({ tokenCredits: 10, reservedCredits: 50 }),
      }),
    );
    expect(res.body.extra).toEqual({ available: 0, appliesTo: 'general' });
  });

  it('maps a read failure to a safe 500 without the error text', async () => {
    const res = await call(
      handlers({
        findBalanceByUser: async () => {
          throw new Error('mongodb://secret@host failed');
        },
      }),
    );
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ code: 'READ_FAILED', error: 'Failed to read the weekly usage' });
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });
});
