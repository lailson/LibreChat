import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { weeklyBalanceSchema, weekWindow } from 'librechat-data-provider';
import type { TWeeklyBalanceConfig } from 'librechat-data-provider';
import type { IBalance, WeeklyResetRequest } from '~/types';
import { matchModelName, findMatchingPattern } from './test-helpers';
import { tenantStorage, runAsSystem } from '~/config/tenantContext';
import { createTransactionMethods } from './transaction';
import { createModels } from '~/models';
import { createTxMethods } from './tx';

const policy = weeklyBalanceSchema.parse({ enabled: true, general: 100, premium: 50 });
const pricing = createTxMethods(mongoose, { matchModelName, findMatchingPattern });
let current: TWeeklyBalanceConfig | undefined = policy;
const methods = createTransactionMethods(mongoose, pricing, { resolvePolicy: async () => current });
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

describe('resetWindow and balance provisioning', () => {
  it('does not create a balance with zero credits for a user without one', async () => {
    const result = await methods.resetWindow(request());
    expect(result).toMatchObject({ ok: true, value: { applied: false, resetsThisWeek: 0 } });
    expect(await mongoose.models.Balance.countDocuments({ user })).toBe(0);
    expect(await methods.resetWindow(request())).toEqual({
      ok: true,
      replayed: true,
      value: result.ok && result.value,
    });
    const created = await methods.reserveBalance({
      user,
      reservationId: 'first',
      amount: 1,
      model: 'gpt-5.4-mini',
      weekly: policy,
      expiresAt: new Date(Date.now() + 60000),
      initialBalance: { user, tokenCredits: 2500 },
    });
    expect(created).toMatchObject({ reserved: true });
    expect((await read())?.tokenCredits).toBe(2500);
  });

  it('never touches extra credits of an existing balance, even on rollover', async () => {
    await mongoose.models.Balance.create({ user, tokenCredits: 1234 });
    expect(await methods.resetWindow(request({ bar: 'both' }))).toMatchObject({ ok: true });
    expect((await read())?.tokenCredits).toBe(1234);
  });
});

describe('committee round 1', () => {
  const TENANT = 'tenant-a';
  const inTenant = <T>(fn: () => Promise<T>): Promise<T> =>
    tenantStorage.run({ tenantId: TENANT }, async () => fn());
  const lastWeek = () => new Date(windowStart().getTime() - 7 * 86400000);
  const Transaction = () => mongoose.models.Transaction;

  /** Fails every ledger finalization (`updateOne`) while `fn` runs; the claim insert still works. */
  async function withLedgerDown<T>(fn: () => Promise<T>): Promise<T> {
    const spy = jest.spyOn(Transaction(), 'updateOne').mockRejectedValue(new Error('ledger down'));
    try {
      return await fn();
    } finally {
      spy.mockRestore();
    }
  }

  /** Pauses the first `User.exists` of the next reset until `release` is called. */
  function pauseFirstUserLookup() {
    const User = mongoose.models.User;
    const original = User.exists.bind(User);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reached: () => void = () => undefined;
    const paused = new Promise<void>((resolve) => (reached = resolve));
    let calls = 0;
    const spy = jest.spyOn(User, 'exists').mockImplementation(((
      filter: Parameters<typeof original>[0],
    ) => {
      calls++;
      if (calls === 1) {
        reached();
        return gate.then(() => original(filter));
      }
      return original(filter);
    }) as unknown as typeof User.exists);
    return { paused, release: () => release(), restore: () => spy.mockRestore() };
  }

  describe('tenant scope', () => {
    beforeEach(async () => {
      await runAsSystem(async () =>
        mongoose.models.User.updateOne({ _id: user }, { $set: { tenantId: TENANT } }),
      );
      await mongoose.models.Balance.create({ user, tokenCredits: 700, tenantId: TENANT });
    });

    it('writes the ledger row of a reset in the tenant of the request', async () => {
      await inTenant(() => consume(10));
      expect(await inTenant(() => methods.resetWindow(request()))).toMatchObject({ ok: true });
      expect(
        await Transaction()
          .findOne({ user, tokenType: 'weekly-reset' })
          .lean<{ tenantId?: string }>(),
      ).toMatchObject({ tenantId: TENANT });
    });

    it('a system repair writes in the balance tenant, so GET and replay survive the rollover', async () => {
      await inTenant(() => consume(10));
      const first = await withLedgerDown(() => inTenant(() => methods.resetWindow(request())));
      expect(first).toMatchObject({ ok: true, replayed: false, value: { applied: true } });

      await runAsSystem(() => methods.repairWeeklyResetTransactions());
      await mongoose.models.Balance.updateOne(
        { user },
        { $set: { 'weekly.windowStart': lastWeek() } },
      );
      await inTenant(() => consume(5));
      expect((await read())?.weekly?.resets).toEqual([]);

      expect(await inTenant(() => methods.getWeeklyReset({ user, operationId: 'op-1' }))).toEqual(
        first.ok && first.value,
      );
      expect(await inTenant(() => methods.resetWindow(request()))).toEqual({
        ok: true,
        replayed: true,
        value: first.ok && first.value,
      });
      expect((await read())?.weekly?.used.general).toBe(5);
      expect(
        await Transaction()
          .find({ user, tokenType: 'weekly-reset' })
          .lean<{ tenantId?: string }[]>(),
      ).toMatchObject([{ tenantId: TENANT }]);
    });
  });

  describe('claim of the operation', () => {
    it('a request paused before the claim replays a no-op that won while the balance appeared', async () => {
      const pause = pauseFirstUserLookup();
      const late = methods.resetWindow(request());
      await pause.paused;
      pause.restore();
      const winner = await methods.resetWindow(request());
      expect(winner).toMatchObject({ ok: true, replayed: false, value: { applied: false } });

      await mongoose.models.Balance.create({ user, tokenCredits: 0 });
      await consume(20);
      pause.release();

      expect(await late).toEqual({ ok: true, replayed: true, value: winner.ok && winner.value });
      expect((await read())?.weekly?.used.general).toBe(20);
      expect(await methods.resetWindow(request())).toMatchObject({
        replayed: true,
        value: { applied: false },
      });
    });

    it('a delayed request that crosses the rollover replays and zeroes nothing', async () => {
      await mongoose.models.Balance.create({ user, tokenCredits: 0 });
      await consume(30);
      const pause = pauseFirstUserLookup();
      const late = methods.resetWindow(request());
      await pause.paused;
      pause.restore();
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
      expect(await Transaction().countDocuments({ user, tokenType: 'weekly-reset' })).toBe(1);
    });
  });

  describe('repair', () => {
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
      /** Markers only, as after an outage that also lost the claims: every repair must insert. */
      await Transaction().deleteMany({});
      const reports = await Promise.all([
        methods.repairWeeklyResetTransactions(),
        methods.repairWeeklyResetTransactions(),
        methods.repairWeeklyResetTransactions(),
      ]);
      expect(reports.reduce((sum, report) => sum + report.failed, 0)).toBe(0);
      for (const id of users) {
        expect(
          await Transaction()
            .find({ user: id, tokenType: 'weekly-reset' })
            .select('+weeklyReset')
            .lean(),
        ).toMatchObject([{ weeklyReset: { applied: true, operationId: 'op-1' } }]);
      }
    });
  });

  it('looks the receipt up by its deterministic id, not by scanning the user ledger', async () => {
    await mongoose.models.Balance.create({ user, tokenCredits: 0 });
    await consume(10);
    await methods.resetWindow(request());
    const spy = jest.spyOn(Transaction(), 'findOne');
    try {
      await methods.getWeeklyReset({ user, operationId: 'op-1' });
      expect(spy.mock.calls[0][0]).toMatchObject({ _id: expect.anything(), user });
    } finally {
      spy.mockRestore();
    }
  });
});
