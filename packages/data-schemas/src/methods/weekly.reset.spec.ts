import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { weeklyBalanceSchema, weekWindow } from 'librechat-data-provider';
import type { TWeeklyBalanceConfig } from 'librechat-data-provider';
import type { IBalance, IBalanceUpdate, WeeklyResetRequest } from '~/types';
import { matchModelName, findMatchingPattern } from './test-helpers';
import { tenantStorage, runAsSystem } from '~/config/tenantContext';
import { createTransactionMethods } from './transaction';
import { createModels } from '~/models';
import { createTxMethods } from './tx';

const policy = weeklyBalanceSchema.parse({ enabled: true, general: 100, premium: 50 });
const pricing = createTxMethods(mongoose, { matchModelName, findMatchingPattern });
let current: TWeeklyBalanceConfig | undefined = policy;
let initial: IBalanceUpdate | undefined;
/** When set, the next policy lookup (after the receipt lookup, before any write) waits on it. */
let pauseHook: (() => Promise<void>) | undefined;
/** When set, the next initial-balance lookup (after reading "no balance") waits on it. */
let provisionHook: (() => Promise<void>) | undefined;
const methods = createTransactionMethods(mongoose, pricing, {
  resolvePolicy: async () => {
    const hook = pauseHook;
    pauseHook = undefined;
    await hook?.();
    return current;
  },
  resolveInitialBalance: async () => {
    const hook = provisionHook;
    provisionHook = undefined;
    await hook?.();
    return initial;
  },
});
let mongo: MongoMemoryServer;
let user: string;

const windowStart = () => {
  const { tz, weekday, hour } = policy.reset;
  return weekWindow(new Date(), tz, weekday, hour).windowStart;
};
const request = (over: Partial<WeeklyResetRequest> = {}): WeeklyResetRequest => ({
  user,
  bar: 'general',
  reason: 'approved by support',
  actor: 'admin',
  operationId: 'op-1',
  ...over,
});
const read = () =>
  mongoose.models.Balance.findOne({ user }).select('+weekly +pendingWeeklyResets').lean<IBalance>();
const consume = (amount: number) =>
  methods.updateBalance({ user, incrementValue: -amount, weekly: { policy } });

beforeAll(async () => {
  createModels(mongoose);
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  current = policy;
  initial = undefined;
  pauseHook = undefined;
  provisionHook = undefined;
  user = new mongoose.Types.ObjectId().toString();
  await mongoose.models.User.create({ _id: user, email: `${user}@example.test` });
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

describe('resetWindow receipt', () => {
  beforeEach(() => mongoose.models.Balance.create({ user, tokenCredits: 700 }));

  it('returns a receipt and replays the same receipt for the same operationId', async () => {
    await consume(40);
    const first = await methods.resetWindow(request());
    expect(first).toEqual({
      ok: true,
      replayed: false,
      value: {
        operationId: 'op-1',
        userId: user,
        bar: 'general',
        applied: true,
        actor: 'admin',
        reason: 'approved by support',
        windowStart: windowStart(),
        resetAt: expect.any(Date),
        resetsThisWeek: 1,
      },
    });
    const replay = await methods.resetWindow(request());
    expect(replay).toEqual({ ok: true, replayed: true, value: first.ok && first.value });
    expect(await methods.getWeeklyReset({ user, operationId: 'op-1' })).toEqual(
      first.ok && first.value,
    );
    expect((await read())?.weekly?.resets).toHaveLength(1);
    expect((await read())?.tokenCredits).toBe(700);
  });

  it('answers a replay from the balance marker while the ledger is missing', async () => {
    await consume(10);
    const first = await methods.resetWindow(request());
    await mongoose.models.Transaction.deleteMany({ user });
    const spy = jest
      .spyOn(mongoose.models.Transaction, 'updateOne')
      .mockRejectedValue(new Error('ledger down'));
    try {
      expect(await methods.getWeeklyReset({ user, operationId: 'op-1' })).toEqual(
        first.ok && first.value,
      );
      expect(await methods.resetWindow(request())).toMatchObject({ ok: true, replayed: true });
    } finally {
      spy.mockRestore();
    }
  });

  it('answers a replay from pendingWeeklyResets after the window turned', async () => {
    await consume(10);
    const first = await methods.resetWindow(request());
    await mongoose.models.Transaction.deleteMany({ user });
    const marker = (await read())?.weekly?.resets[0];
    await mongoose.models.Balance.updateOne(
      { user },
      { $set: { pendingWeeklyResets: [marker], 'weekly.resets': [] } },
    );
    expect(await methods.getWeeklyReset({ user, operationId: 'op-1' })).toEqual(
      first.ok && first.value,
    );
    expect(await methods.resetWindow(request())).toMatchObject({ ok: true, replayed: true });
  });

  it('keeps a successful reset when only the ledger write fails', async () => {
    await consume(10);
    const spy = jest
      .spyOn(mongoose.models.Transaction, 'updateOne')
      .mockRejectedValue(new Error('ledger down'));
    try {
      expect(await methods.resetWindow(request())).toMatchObject({ ok: true, replayed: false });
    } finally {
      spy.mockRestore();
    }
    expect((await read())?.weekly?.used.general).toBe(0);
    expect(await methods.repairWeeklyResetTransactions({ user })).toMatchObject({ failed: 0 });
    expect(await mongoose.models.Transaction.countDocuments({ user })).toBe(1);
  });

  it('refuses another body under the same operationId with OPERATION_CONFLICT', async () => {
    await consume(10);
    await methods.resetWindow(request());
    for (const over of [
      { bar: 'both' as const },
      { reason: 'another reason' },
      { actor: 'other-admin' },
      { expectedWindowStart: new Date(windowStart().getTime() - 7 * 86400000) },
    ]) {
      expect(await methods.resetWindow(request(over))).toEqual({
        ok: false,
        error: { code: 'OPERATION_CONFLICT' },
      });
    }
    expect(
      await methods.resetWindow(request({ expectedWindowStart: windowStart() })),
    ).toMatchObject({ ok: true, replayed: true });
  });

  it('scopes operationId per user, so a group batch reuses one id', async () => {
    const other = new mongoose.Types.ObjectId().toString();
    await mongoose.models.User.create({ _id: other, email: `${other}@example.test` });
    await mongoose.models.Balance.create({ user: other, tokenCredits: 5 });
    await consume(10);
    expect(await methods.resetWindow(request())).toMatchObject({ ok: true, replayed: false });
    expect(await methods.resetWindow(request({ user: other }))).toMatchObject({
      ok: true,
      replayed: false,
      value: { userId: other },
    });
  });

  it('refuses the weekly ceiling with RESET_LIMIT_REACHED', async () => {
    await consume(10);
    await methods.resetWindow(request());
    await consume(5);
    expect(await methods.resetWindow(request({ operationId: 'op-2' }))).toEqual({
      ok: false,
      error: { code: 'RESET_LIMIT_REACHED' },
    });
    expect((await read())?.weekly?.used.general).toBe(5);
  });

  it('counts resets of the week in the receipt', async () => {
    current = { ...policy, maxResetsPerWeek: 3 };
    await consume(10);
    await methods.resetWindow(request());
    await consume(10);
    expect(await methods.resetWindow(request({ operationId: 'op-2' }))).toMatchObject({
      value: { resetsThisWeek: 2, applied: true },
    });
    expect(await methods.resetWindow(request({ operationId: 'op-3' }))).toMatchObject({
      value: { resetsThisWeek: 2, applied: false },
    });
  });

  it('refuses a stale expectedWindowStart with WINDOW_MISMATCH and changes nothing', async () => {
    await consume(30);
    const previous = new Date(windowStart().getTime() - 7 * 86400000);
    expect(await methods.resetWindow(request({ expectedWindowStart: previous }))).toEqual({
      ok: false,
      error: { code: 'WINDOW_MISMATCH' },
    });
    expect((await read())?.weekly?.used.general).toBe(30);
    expect(await methods.getWeeklyReset({ user, operationId: 'op-1' })).toBeNull();
  });

  it("yesterday's reset does not zero today's window", async () => {
    await consume(30);
    await methods.resetWindow(request());
    const previous = new Date(windowStart().getTime() - 7 * 86400000);
    await mongoose.models.Balance.updateOne(
      { user },
      { $set: { 'weekly.windowStart': previous, 'weekly.used.general': 60 } },
    );
    await consume(20);
    expect((await read())?.weekly).toMatchObject({
      windowStart: windowStart(),
      used: { general: 20 },
      resets: [],
    });
    expect(await methods.resetWindow(request())).toMatchObject({ ok: true, replayed: true });
    expect((await read())?.weekly?.used.general).toBe(20);
  });

  it('refuses an unknown bar with INVALID_BAR', async () => {
    expect(
      await methods.resetWindow(request({ bar: 'extra' as WeeklyResetRequest['bar'] })),
    ).toEqual({ ok: false, error: { code: 'INVALID_BAR' } });
  });

  it('refuses a tenant without weekly with WEEKLY_DISABLED', async () => {
    current = undefined;
    expect(await methods.resetWindow(request())).toEqual({
      ok: false,
      error: { code: 'WEEKLY_DISABLED' },
    });
  });

  it('refuses a missing user with USER_NOT_FOUND', async () => {
    expect(
      await methods.resetWindow(request({ user: new mongoose.Types.ObjectId().toString() })),
    ).toEqual({ ok: false, error: { code: 'USER_NOT_FOUND' } });
  });

  it('serializes a reset with concurrent consumption without loss or duplication', async () => {
    current = { ...policy, general: 1000, maxResetsPerWeek: 1 };
    await methods.updateBalance({ user, incrementValue: -1, weekly: { policy: current } });
    const charges = Array.from({ length: 10 }, () =>
      methods.updateBalance({ user, incrementValue: -7, weekly: { policy: current! } }),
    );
    const [reset] = await Promise.all([methods.resetWindow(request()), ...charges]);
    expect(reset).toMatchObject({ ok: true, value: { applied: true } });
    const used = (await read())?.weekly?.used.general ?? -1;
    /** Each charge landed either before the reset (zeroed) or after it (kept), never lost twice. */
    expect(used % 7).toBe(0);
    expect(used).toBeGreaterThanOrEqual(0);
    expect(used).toBeLessThanOrEqual(70);
    expect((await read())?.tokenCredits).toBe(700);
  });
});

/** Pauses the next reset after its receipt lookup; resolves `paused` once it is waiting. */
function pauseNextReset() {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let reached: () => void = () => undefined;
  const paused = new Promise<void>((resolve) => (reached = resolve));
  pauseHook = async () => {
    reached();
    await gate;
  };
  return { paused, release: () => release() };
}

const TENANT = 'tenant-a';
const inTenant = <T>(fn: () => Promise<T>): Promise<T> =>
  tenantStorage.run({ tenantId: TENANT }, async () => fn());
const lastWeek = () => new Date(windowStart().getTime() - 7 * 86400000);
const Transaction = () => mongoose.models.Transaction;
const ledger = (id = user) =>
  Transaction()
    .find({ user: id, tokenType: 'weekly-reset' })
    .select('+weeklyReset')
    .lean<{ tenantId?: string; weeklyReset: Record<string, unknown> }[]>();

/** Fails every ledger write (`updateOne`) while `fn` runs. */
async function withLedgerDown<T>(fn: () => Promise<T>): Promise<T> {
  const spy = jest.spyOn(Transaction(), 'updateOne').mockRejectedValue(new Error('ledger down'));
  try {
    return await fn();
  } finally {
    spy.mockRestore();
  }
}

describe('a missing balance is provisioned as the first admission would', () => {
  const refill = {
    tokenCredits: 2500,
    autoRefillEnabled: true,
    refillIntervalValue: 7,
    refillIntervalUnit: 'days' as const,
    refillAmount: 900,
  };
  const comparable = ({
    _id,
    user: _u,
    weekly: _w,
    reservations: _r,
    reservedCredits: _c,
    lastRefill,
    createdAt: _ca,
    updatedAt: _ua,
    __v,
    ...rest
  }: IBalance & { createdAt?: Date; updatedAt?: Date; __v?: number }) => ({
    ...rest,
    idIsUser: _id.toString() === _u.toString(),
    hasLastRefill: lastRefill instanceof Date,
  });

  it('creates the same balance document as reserveBalance with the same initial fields', async () => {
    const admitted = new mongoose.Types.ObjectId().toString();
    await mongoose.models.User.create({ _id: admitted, email: `${admitted}@example.test` });
    initial = { user, ...refill, lastRefill: new Date() };
    expect(await methods.resetWindow(request())).toMatchObject({
      ok: true,
      value: { applied: false, resetsThisWeek: 0 },
    });
    await methods.reserveBalance({
      user: admitted,
      reservationId: 'first',
      amount: 1,
      model: 'gpt-5.4-mini',
      weekly: policy,
      expiresAt: new Date(Date.now() + 60000),
      initialBalance: { user: admitted, ...refill, lastRefill: new Date() },
    });
    const byReset = await mongoose.models.Balance.findOne({ user }).lean<IBalance>();
    const byAdmission = await mongoose.models.Balance.findOne({ user: admitted }).lean<IBalance>();
    expect(comparable(byReset!)).toEqual(comparable(byAdmission!));
    expect(comparable(byReset!)).toMatchObject({ tokenCredits: 2500, idIsUser: true });
  });

  it('falls back to the same zero-credit record as admission when no startBalance is set', async () => {
    await methods.resetWindow(request());
    expect((await read())?.tokenCredits).toBe(0);
  });

  it('a reset and an admission provisioning at once leave one balance', async () => {
    initial = { user, tokenCredits: 2500 };
    const [reset, admitted] = await Promise.all([
      methods.resetWindow(request()),
      methods.reserveBalance({
        user,
        reservationId: 'first',
        amount: 1,
        model: 'gpt-5.4-mini',
        weekly: policy,
        expiresAt: new Date(Date.now() + 60000),
        initialBalance: { user, tokenCredits: 2500 },
      }),
    ]);
    expect(reset).toMatchObject({ ok: true });
    expect(admitted).toMatchObject({ reserved: true });
    expect(await mongoose.models.Balance.countDocuments({ user })).toBe(1);
    expect((await read())?.tokenCredits).toBe(2500);
  });

  it('never touches extra credits of an existing balance, even on rollover', async () => {
    await mongoose.models.Balance.create({ user, tokenCredits: 1234 });
    expect(await methods.resetWindow(request({ bar: 'both' }))).toMatchObject({ ok: true });
    expect((await read())?.tokenCredits).toBe(1234);
  });
});

describe('committee round 2', () => {
  it('Astra: a request paused before deciding replays the no-op that won, and zeroes nothing', async () => {
    const pause = pauseNextReset();
    const late = methods.resetWindow(request());
    await pause.paused;
    const winner = await methods.resetWindow(request());
    expect(winner).toMatchObject({ ok: true, replayed: false, value: { applied: false } });
    const [row] = await ledger();
    await consume(20);
    pause.release();

    expect(await late).toEqual({ ok: true, replayed: true, value: winner.ok && winner.value });
    expect((await read())?.weekly?.used.general).toBe(20);
    expect(await ledger()).toEqual([row]);
  });

  /**
   * Astra's sequence on this design: there is no claim or lease left to age, so the stall length
   * does not matter. The stale owner already read "no balance" when it stops.
   */
  it('Astra exact: an owner that read "no balance" and stalled replays the winner and zeroes nothing', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reached: () => void = () => undefined;
    const paused = new Promise<void>((resolve) => (reached = resolve));
    provisionHook = async () => {
      reached();
      await gate;
    };
    const stale = methods.resetWindow(request());
    await paused;
    const winner = await methods.resetWindow(request());
    expect(winner).toMatchObject({ ok: true, replayed: false, value: { applied: false } });
    const [row] = await ledger();
    await consume(20);
    release();

    expect(await stale).toEqual({ ok: true, replayed: true, value: winner.ok && winner.value });
    expect((await read())?.weekly?.used.general).toBe(20);
    expect(await ledger()).toEqual([row]);
    expect(await mongoose.models.Balance.countDocuments({ user })).toBe(1);
  });

  it('a request delayed past the rollover replays and never resets the newer window', async () => {
    await mongoose.models.Balance.create({ user, tokenCredits: 0 });
    await consume(30);
    const pause = pauseNextReset();
    const late = methods.resetWindow(request());
    await pause.paused;
    const winner = await withLedgerDown(() => methods.resetWindow(request()));
    expect(winner).toMatchObject({ ok: true, replayed: false, value: { applied: true } });
    await mongoose.models.Balance.updateOne(
      { user },
      { $set: { 'weekly.windowStart': lastWeek() } },
    );
    await withLedgerDown(() => consume(12));
    expect((await read())?.pendingWeeklyResets).toHaveLength(1);
    pause.release();

    expect(await late).toEqual({ ok: true, replayed: true, value: winner.ok && winner.value });
    expect((await read())?.weekly?.used.general).toBe(12);
  });

  it('a request whose window turned while it waited, with no earlier reset, is WINDOW_MISMATCH', async () => {
    await mongoose.models.Balance.create({ user, tokenCredits: 0 });
    await consume(30);
    const next = new Date(windowStart().getTime() + 7 * 86400000);
    await mongoose.models.Balance.updateOne({ user }, { $set: { 'weekly.windowStart': next } });
    expect(await methods.resetWindow(request())).toEqual({
      ok: false,
      error: { code: 'WINDOW_MISMATCH' },
    });
  });

  it('concurrent resets with one operationId apply once and replay the same receipt', async () => {
    await mongoose.models.Balance.create({ user, tokenCredits: 0 });
    await consume(40);
    const results = await Promise.all(
      Array.from({ length: 6 }, () => methods.resetWindow(request())),
    );
    const fresh = results.filter((result) => result.ok && !result.replayed);
    expect(fresh).toHaveLength(1);
    const receipt = fresh[0].ok && fresh[0].value;
    expect(receipt).toMatchObject({ applied: true, resetsThisWeek: 1 });
    for (const result of results) {
      expect(result).toMatchObject({ ok: true, value: receipt });
    }
    expect((await read())?.weekly?.resets).toHaveLength(1);
    expect(await ledger()).toHaveLength(1);
  });

  it('a written receipt is immutable: a repair never rewrites it', async () => {
    await mongoose.models.Balance.create({ user, tokenCredits: 0 });
    await consume(10);
    await methods.resetWindow(request());
    const [row] = await ledger();
    await mongoose.models.Balance.updateOne(
      { user },
      {
        $set: {
          'weekly.resets.0.reason': 'tampered',
          'weekly.resets.0.applied': false,
          'weekly.resets.0.ledgerRecorded': false,
        },
      },
    );
    await methods.repairWeeklyResetTransactions({ user });
    expect(await ledger()).toEqual([row]);
  });

  describe('tenant scope', () => {
    beforeEach(async () => {
      await runAsSystem(async () =>
        mongoose.models.User.updateOne({ _id: user }, { $set: { tenantId: TENANT } }),
      );
    });

    it('writes the ledger row of a reset in the tenant of the request', async () => {
      await mongoose.models.Balance.create({ user, tokenCredits: 700, tenantId: TENANT });
      await inTenant(() => consume(10));
      expect(await inTenant(() => methods.resetWindow(request()))).toMatchObject({ ok: true });
      expect(await ledger()).toMatchObject([{ tenantId: TENANT }]);
    });

    it('provisions a missing balance in the target tenant for a caller without one', async () => {
      initial = { user, tokenCredits: 2500 };
      expect(await methods.resetWindow(request())).toMatchObject({ ok: true });
      expect(await mongoose.models.Balance.findOne({ user }).lean()).toMatchObject({
        tenantId: TENANT,
        tokenCredits: 2500,
      });
      expect(await ledger()).toMatchObject([{ tenantId: TENANT }]);
    });

    it('Fable: a caller without tenant, a tenant balance, repair and rollover replay without a second reset', async () => {
      await mongoose.models.Balance.create({ user, tokenCredits: 700, tenantId: TENANT });
      await inTenant(() => consume(10));
      const first = await withLedgerDown(() => methods.resetWindow(request()));
      expect(first).toMatchObject({ ok: true, replayed: false, value: { applied: true } });

      await runAsSystem(() => methods.repairWeeklyResetTransactions());
      expect(await ledger()).toMatchObject([{ tenantId: TENANT }]);
      await mongoose.models.Balance.updateOne(
        { user },
        { $set: { 'weekly.windowStart': lastWeek() } },
      );
      await inTenant(() => consume(5));
      expect((await read())?.weekly?.resets).toEqual([]);

      expect(await methods.getWeeklyReset({ user, operationId: 'op-1' })).toEqual(
        first.ok && first.value,
      );
      expect(await inTenant(() => methods.getWeeklyReset({ user, operationId: 'op-1' }))).toEqual(
        first.ok && first.value,
      );
      expect(await methods.resetWindow(request())).toEqual({
        ok: true,
        replayed: true,
        value: first.ok && first.value,
      });
      expect((await read())?.weekly?.used.general).toBe(5);
    });

    it('a ledger row hidden from the balance tenant is a failure, not a recorded marker', async () => {
      await mongoose.models.Balance.create({ user, tokenCredits: 700, tenantId: TENANT });
      await inTenant(() => consume(10));
      await withLedgerDown(() => methods.resetWindow(request()));
      const marker = (await read())?.weekly?.resets[0];
      await runAsSystem(async () =>
        Transaction().create({
          _id: marker?.transactionId,
          user,
          tokenType: 'weekly-reset',
          rawAmount: 0,
          tenantId: 'other-tenant',
        }),
      );
      expect(await runAsSystem(() => methods.repairWeeklyResetTransactions())).toMatchObject({
        failed: 1,
      });
      expect((await read())?.weekly?.resets[0].ledgerRecorded).not.toBe(true);
    });
  });

  it('overlapping repairs never duplicate a ledger row', async () => {
    const users = [user];
    for (let i = 0; i < 3; i++) {
      const other = new mongoose.Types.ObjectId().toString();
      await mongoose.models.User.create({ _id: other, email: `${other}@example.test` });
      users.push(other);
    }
    for (const id of users) {
      await mongoose.models.Balance.create({ user: id, tokenCredits: 0 });
      await methods.updateBalance({ user: id, incrementValue: -3, weekly: { policy } });
      await withLedgerDown(() => methods.resetWindow(request({ user: id })));
    }
    const reports = await Promise.all([
      methods.repairWeeklyResetTransactions(),
      methods.repairWeeklyResetTransactions(),
      methods.repairWeeklyResetTransactions(),
    ]);
    expect(reports.reduce((sum, report) => sum + report.failed, 0)).toBe(0);
    for (const id of users) {
      expect(await ledger(id)).toMatchObject([
        { weeklyReset: { applied: true, operationId: 'op-1' } },
      ]);
    }
  });

  it('looks the receipt up by its deterministic id, not by scanning the user ledger', async () => {
    await mongoose.models.Balance.create({ user, tokenCredits: 0 });
    await consume(10);
    await methods.resetWindow(request());
    /** Only the ledger holds it now, as after a rollover. */
    await mongoose.models.Balance.updateOne({ user }, { $set: { 'weekly.resets': [] } });
    const spy = jest.spyOn(Transaction(), 'findOne');
    try {
      expect(await methods.getWeeklyReset({ user, operationId: 'op-1' })).toMatchObject({
        operationId: 'op-1',
      });
      expect(spy.mock.calls[0][0]).toMatchObject({ _id: expect.anything(), user });
    } finally {
      spy.mockRestore();
    }
  });
});

describe('committee round 3 (controlled clock)', () => {
  /** Only `Date` is faked: the Mongo driver keeps its real timers. */
  const clock = (iso: string) => {
    jest.useFakeTimers({
      now: new Date(iso),
      doNotFake: [
        'nextTick',
        'setImmediate',
        'clearImmediate',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'queueMicrotask',
        'hrtime',
        'performance',
      ],
    });
  };
  /** Wednesday of the week starting Saturday 2026-11-21 03:00Z, and of the next one. */
  const THIS_WEEK = '2026-11-25T15:00:00.000Z';
  const NEXT_WEEK = '2026-12-02T15:00:00.000Z';

  afterEach(() => jest.useRealTimers());

  it('Astra 1: a request paused before the policy, past a rollover, never resets the new week', async () => {
    clock(THIS_WEEK);
    await mongoose.models.Balance.create({ user, tokenCredits: 0 });
    await consume(10);
    const pause = pauseNextReset();
    const late = methods.resetWindow(request());
    await pause.paused;
    const winner = await methods.resetWindow(request());
    expect(winner).toMatchObject({ ok: true, replayed: false, value: { applied: true } });

    jest.setSystemTime(new Date(NEXT_WEEK));
    await consume(20);
    expect((await read())?.weekly?.used.general).toBe(20);
    pause.release();

    expect(await late).toEqual({ ok: true, replayed: true, value: winner.ok && winner.value });
    expect((await read())?.weekly?.used.general).toBe(20);
  });

  it('Astra 1b: the same pause with no earlier receipt answers WINDOW_MISMATCH', async () => {
    clock(THIS_WEEK);
    await mongoose.models.Balance.create({ user, tokenCredits: 0 });
    await consume(10);
    const pause = pauseNextReset();
    const late = methods.resetWindow(request());
    await pause.paused;
    jest.setSystemTime(new Date(NEXT_WEEK));
    await consume(20);
    pause.release();

    expect(await late).toEqual({ ok: false, error: { code: 'WINDOW_MISMATCH' } });
    expect((await read())?.weekly?.used.general).toBe(20);
  });

  it('Astra 2: a retry reading the receipt while the repair moves it to the ledger replays', async () => {
    clock(THIS_WEEK);
    await mongoose.models.Balance.create({ user, tokenCredits: 0 });
    await consume(10);
    const first = await withLedgerDown(() => methods.resetWindow(request()));
    expect(first).toMatchObject({ ok: true, replayed: false, value: { applied: true } });

    jest.setSystemTime(new Date(NEXT_WEEK));
    await withLedgerDown(() => consume(20));
    expect((await read())?.pendingWeeklyResets).toHaveLength(1);

    /**
     * The retry's FIRST receipt read (ledger or balance, whichever the code reads first) returns,
     * then waits while the repair writes the ledger row and removes the pending marker.
     */
    let reached: () => void = () => undefined;
    const paused = new Promise<void>((resolve) => (reached = resolve));
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    const pauseFirst = (Model: (typeof mongoose.models)[string]) => {
      const original = Model.findOne.bind(Model);
      return jest.spyOn(Model, 'findOne').mockImplementation(((
        ...args: Parameters<typeof original>
      ) => {
        const query = original(...args);
        calls++;
        if (calls === 1) {
          const run = query.exec.bind(query);
          query.exec = async () => {
            const result = await run();
            reached();
            await gate;
            return result;
          };
        }
        return query;
      }) as unknown as typeof Model.findOne);
    };
    const spies = [pauseFirst(Transaction()), pauseFirst(mongoose.models.Balance)];
    try {
      const retry = methods.resetWindow(request());
      await paused;
      for (const spy of spies) {
        spy.mockRestore();
      }
      expect(await methods.repairWeeklyResetTransactions({ user })).toMatchObject({ failed: 0 });
      expect((await read())?.pendingWeeklyResets).toHaveLength(0);
      release();

      expect(await retry).toEqual({ ok: true, replayed: true, value: first.ok && first.value });
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
    }
    expect((await read())?.weekly?.used.general).toBe(20);
  });
});
