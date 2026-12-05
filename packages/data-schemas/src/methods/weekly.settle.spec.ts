/**
 * Settlements after the turn of the day with no admission in between (#400 round 3), extra
 * credits of a hold whose day closed, image rollback, and the fences the committee's mutations
 * left untested. Scenarios V1-V4 and C4b come from the committee's probes; synthetic data,
 * controlled clock, mongodb-memory-server.
 */
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { weeklyBalanceSchema } from 'librechat-data-provider';
import type { TWeeklyBalanceConfig } from 'librechat-data-provider';
import type { IBalance, WeeklyCharge } from '~/types';
import { createWeeklyMethods as createBaseWeekly } from './__fixtures__/weeklyBase';
import { matchModelName, findMatchingPattern } from './test-helpers';
import { createTransactionMethods } from './transaction';
import { weeklyUsageView } from '~/utils/admission';
import { createModels } from '~/models';
import { createTxMethods } from './tx';

jest.setTimeout(120000);

const PREMIUM = 'anthropic/claude-opus-4.6';
const GENERAL = 'gpt-5.4-mini';
const LIMIT = 2_000_000;
const raw = {
  enabled: true,
  general: LIMIT,
  premium: LIMIT,
  premiumModels: [PREMIUM],
  reset: { weekday: 6, hour: 0, tz: 'America/Fortaleza' },
};
const daily = weeklyBalanceSchema.parse({ ...raw, windows: { general: 'day' } });
const weekOnly = weeklyBalanceSchema.parse({ ...raw, general: 4_000_000 });
/** What an image without daily bars reads from the new YAML: `windows` dropped, 2M per week. */
const oldImage = weeklyBalanceSchema.parse(raw);

let policy: TWeeklyBalanceConfig = daily;
const pricing = createTxMethods(mongoose, { matchModelName, findMatchingPattern });
const methods = createTransactionMethods(mongoose, pricing, { resolvePolicy: async () => policy });
const base = createBaseWeekly(mongoose, (name: string) => name.toLowerCase());
let mongo: MongoMemoryServer;
let user: string;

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

beforeAll(async () => {
  createModels(mongoose);
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
beforeEach(async () => {
  policy = daily;
  await mongoose.connection.dropDatabase();
  user = new mongoose.Types.ObjectId().toString();
  await mongoose.models.User.create({ _id: user, email: `${user}@example.test` });
  await mongoose.models.Balance.create({ user, tokenCredits: 0 });
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

const read = () =>
  mongoose.models.Balance.findOne({ user })
    .select('+weekly +reservations +reservedCredits')
    .lean<IBalance>() as Promise<IBalance>;
const credits = (amount: number) =>
  mongoose.models.Balance.updateOne({ user }, { $set: { tokenCredits: amount } });
const consume = (amount: number, model?: string, p: TWeeklyBalanceConfig = policy) =>
  methods.updateBalance({ user, incrementValue: -amount, weekly: { policy: p, model } });
const reserve = (
  id: string,
  amount: number,
  model = GENERAL,
  p: TWeeklyBalanceConfig = policy,
  ttlMinutes = 10,
) =>
  methods.reserveBalance({
    user,
    reservationId: id,
    amount,
    model,
    weekly: p,
    expiresAt: new Date(Date.now() + ttlMinutes * 60000),
  });
const release = (id: string, bar: 'general' | 'premium' = 'general', amount = 0) =>
  methods.releaseBalanceReservation({ user, reservationId: id, amount, bar });
/**
 * A debit with the context production builds for the turn (weeklyChargeContext), in credits; the
 * priced path through createTransaction is covered in packages/api checkBalance.crossbar.spec.
 */
const settle = (amount: number, model: string, weekly: Omit<WeeklyCharge, 'policy' | 'model'>) =>
  methods.updateBalance({
    user,
    incrementValue: -amount,
    weekly: { policy, model, ...weekly },
  } as never);
const view = async (p: TWeeklyBalanceConfig = policy) =>
  weeklyUsageView(await read(), p, new Date());

/** Holds `count` General turns admitted at `before` and settles 1M each at `after`. */
async function burst(count: number, before: string, after: string) {
  clock(before);
  const holds = [];
  for (let i = 0; i < count; i++) {
    holds.push(await reserve(`t${i}`, 10_000));
  }
  clock(after);
  for (let i = 0; i < count; i++) {
    await settle(1_000_000, GENERAL, {
      reservationId: `t${i}`,
      windowStart: holds[i]?.windowStart,
    });
  }
}

/** Pauses the first call of `method` that matches and runs `during` before letting it through. */
function interleave(
  method: 'updateOne' | 'findOneAndUpdate',
  match: (filter: unknown, update: unknown) => boolean,
  during: () => Promise<void>,
) {
  const Balance = mongoose.models.Balance;
  const original = (Balance[method] as (...args: unknown[]) => unknown).bind(Balance);
  let fired = false;
  jest.spyOn(Balance, method).mockImplementation(((
    filter: unknown,
    update: unknown,
    ...rest: unknown[]
  ) => {
    if (fired || !match(filter, update)) {
      return original(filter, update, ...rest);
    }
    fired = true;
    if (method === 'updateOne') {
      return (async () => {
        await during();
        return original(filter, update, ...rest);
      })();
    }
    return {
      lean: async () => {
        await during();
        return (original(filter, update, ...rest) as { lean: () => Promise<unknown> }).lean();
      },
    };
  }) as never);
  return () => fired;
}
const any = () => true;

/** Tuesday 2026-12-08 in Fortaleza (UTC-3); the week started Saturday 2026-12-05 03:00Z. */
const TUE_NOON = '2026-12-08T15:00:00Z';
const TUE_2359 = '2026-12-09T02:59:00Z';
const TUE_LAST = '2026-12-09T02:59:59.900Z';
const WED_00 = '2026-12-09T03:00:00Z';
const WED_0030 = '2026-12-09T03:00:30Z';
const WED_0600 = '2026-12-09T09:00:30Z';
const FRI_2359 = '2026-12-12T02:59:00Z';
const SAT_00 = '2026-12-12T03:00:00Z';
const SAT_0030 = '2026-12-12T03:00:30Z';

describe('a turn in flight at midnight with no admission after it (B1)', () => {
  test('V1: five turns settled at 00:00:30 are charged to the new day', async () => {
    clock(TUE_NOON);
    await consume(1_500_000);
    await burst(5, TUE_2359, WED_0030);
    const record = await read();
    expect(record.weekly?.barStarts?.general).toEqual(new Date(WED_00));
    expect(record.weekly?.used.general).toBe(5_000_000);
    /** The day turned under the settlement: yesterday's holds are not today's reservation. */
    expect(record.weekly?.reserved.general).toBe(0);
    expect((await view()).general.used).toBe(5_000_000);
    expect(await reserve('next', 1)).toMatchObject({ reserved: false });
  });

  test('V4: settled six hours after midnight, still charged to that day', async () => {
    clock(TUE_NOON);
    await consume(1_500_000);
    await burst(5, TUE_2359, WED_0600);
    const record = await read();
    expect(record.weekly?.barStarts?.general).toEqual(new Date(WED_00));
    expect(record.weekly?.used.general).toBe(5_000_000);
    expect(await reserve('next', 1)).toMatchObject({ reserved: false });
  });

  test('C4b: one turn and its release leave the debit in the new day', async () => {
    await burst(1, TUE_2359, WED_0030);
    await release('t0');
    const record = await read();
    expect(record.weekly?.barStarts?.general).toEqual(new Date(WED_00));
    expect(record.weekly?.used.general).toBe(1_000_000);
    expect(record.weekly?.reserved.general).toBe(0);
    expect(record.reservations).toEqual([]);
  });

  test('V3: across Saturday the General debit lands on Saturday and the closed week is dropped', async () => {
    clock('2026-12-11T15:00:00Z');
    await consume(800_000);
    await consume(900_000, PREMIUM);
    clock(FRI_2359);
    const general = await reserve('g', 10_000);
    const premium = await reserve('p', 10_000, PREMIUM);
    const context = {
      reservationId: 'g',
      windowStart: general?.windowStart,
      barReservations: { general: 'g', premium: 'p' },
    };
    clock(SAT_0030);
    await settle(1_000_000, GENERAL, context);
    await settle(300_000, PREMIUM, context);
    expect(premium).toMatchObject({ reserved: true });
    const record = await read();
    expect(record.weekly?.windowStart).toEqual(new Date(SAT_00));
    expect(record.weekly?.barStarts?.general).toEqual(new Date(SAT_00));
    expect(record.weekly?.used).toEqual({ general: 1_000_000, premium: 0 });
  });

  test('both bars mid-week: General to the new day, Premium to its week', async () => {
    clock(TUE_2359);
    const general = await reserve('g', 10_000);
    await reserve('p', 10_000, PREMIUM);
    const context = {
      reservationId: 'g',
      windowStart: general?.windowStart,
      barReservations: { general: 'g', premium: 'p' },
    };
    clock(WED_0030);
    await settle(1_000_000, GENERAL, context);
    await settle(300_000, PREMIUM, context);
    const record = await read();
    expect(record.weekly?.barStarts?.general).toEqual(new Date(WED_00));
    expect(record.weekly?.used).toEqual({ general: 1_000_000, premium: 300_000 });
    expect(record.weekly?.reserved.premium).toBe(0);
  });

  test('a weekly-only policy keeps the admission week, as before #665', async () => {
    policy = weekOnly;
    await burst(1, TUE_2359, WED_0030);
    expect((await read()).weekly?.used.general).toBe(1_000_000);
    await burst(1, FRI_2359, SAT_0030);
    const record = await read();
    expect(record.weekly?.windowStart).toEqual(new Date('2026-12-05T03:00:00Z'));
    expect(record.weekly?.barStarts).toBeUndefined();
    expect((await view()).general.used).toBe(0);
  });

  test('a stale daily settlement on the next day after the switch to weekly keeps the week', async () => {
    clock(TUE_NOON);
    await consume(1_200_000);
    const late = await reserve('late', 10_000);
    policy = weekOnly;
    await reserve('weekly', 1);
    clock(WED_0600);
    await methods.updateBalance({
      user,
      incrementValue: -300_000,
      weekly: {
        policy: daily,
        model: GENERAL,
        reservationId: 'late',
        windowStart: late?.windowStart,
      },
    });
    const record = await read();
    expect(record.weekly?.barStarts?.general).toBeUndefined();
    expect(record.weekly?.used.general).toBe(1_500_000);
  });

  test('a settlement whose clock lags a peer that opened the day still charges today', async () => {
    clock(TUE_2359);
    const late = await reserve('late', 10_000);
    clock('2026-12-09T03:00:10Z');
    await reserve('peer', 1);
    clock(TUE_LAST);
    await settle(1_000_000, GENERAL, { reservationId: 'late', windowStart: late?.windowStart });
    const record = await read();
    expect(record.weekly?.barStarts?.general).toEqual(new Date(WED_00));
    expect(record.weekly?.used.general).toBe(1_000_000);
    expect(record.weekly?.reserved.general).toBe(1);
  });

  test('concurrent: six late settlements and twenty admissions at 00:00:30 lose no debit', async () => {
    clock(TUE_NOON);
    await consume(1_500_000);
    clock(TUE_2359);
    const holds = [];
    for (let i = 0; i < 6; i++) {
      holds.push(await reserve(`t${i}`, 10_000));
    }
    clock(WED_0030);
    const results = await Promise.all([
      ...holds.map((held, i) =>
        settle(500_000, GENERAL, { reservationId: `t${i}`, windowStart: held?.windowStart }),
      ),
      ...Array.from({ length: 20 }, (_, i) => reserve(`n${i}`, 300_000)),
    ]);
    const record = await read();
    expect(record.weekly?.barStarts?.general).toEqual(new Date(WED_00));
    expect(record.weekly?.used.general).toBe(3_000_000);
    expect(record.weekly?.used.general).toBeGreaterThanOrEqual(0);
    expect(record.weekly?.reserved.general).toBeLessThanOrEqual(LIMIT);
    expect(results.length).toBe(26);
  });

  test('concurrent at Saturday 00:00: 25 admissions after a full Friday hold one day', async () => {
    clock('2026-12-11T15:00:00Z');
    await consume(LIMIT);
    await consume(1_500_000, PREMIUM);
    clock(SAT_00);
    const results = await Promise.all([
      ...Array.from({ length: 20 }, (_, i) => reserve(`g${i}`, 300_000)),
      ...Array.from({ length: 5 }, (_, i) => reserve(`p${i}`, 600_000, PREMIUM)),
    ]);
    const record = await read();
    expect(results.filter((result) => result?.reserved).length).toBeLessThan(25);
    expect(record.weekly?.windowStart).toEqual(new Date(SAT_00));
    expect(record.weekly?.used).toEqual({ general: 0, premium: 0 });
    /** Friday's full General day and the closed Premium week give exactly one day and one week. */
    expect(record.weekly?.reserved).toEqual({ general: LIMIT, premium: LIMIT });
  });
});

describe('extra credits of a hold whose day closed (B2)', () => {
  /** Tuesday full, a 1M turn admitted at 23:59 on extra credits alone. */
  const lateOnExtras = async (id = 'late', amount = 1_000_000) => {
    clock(TUE_NOON);
    await consume(LIMIT);
    clock(TUE_2359);
    const held = await reserve(id, amount);
    expect(held).toMatchObject({ reserved: true });
    return held;
  };

  test('with the new day full, the turn pays its overflow from its own extras', async () => {
    await credits(1_000_000);
    const late = await lateOnExtras();
    expect((await read()).reservedCredits).toBe(1_000_000);
    clock('2026-12-09T03:10:00Z');
    await consume(LIMIT);
    clock('2026-12-09T03:20:00Z');
    await settle(1_000_000, GENERAL, { reservationId: 'late', windowStart: late?.windowStart });
    await release('late');
    const record = await read();
    expect(record.weekly?.used.general).toBe(LIMIT);
    expect(record.tokenCredits).toBe(0);
    expect(record.reservedCredits).toBe(0);
  });

  test('with no admission after midnight, the new day takes the debit and the extras come back', async () => {
    await credits(1_000_000);
    const late = await lateOnExtras();
    clock(WED_0030);
    await settle(1_000_000, GENERAL, { reservationId: 'late', windowStart: late?.windowStart });
    await release('late');
    const record = await read();
    expect(record.weekly?.used.general).toBe(1_000_000);
    expect(record.tokenCredits).toBe(1_000_000);
    expect(record.reservedCredits).toBe(0);
  });

  test('a partial overflow spends only what exceeds the new day', async () => {
    await credits(1_000_000);
    const late = await lateOnExtras();
    clock('2026-12-09T03:10:00Z');
    await consume(1_600_000);
    clock('2026-12-09T03:20:00Z');
    await settle(1_000_000, GENERAL, { reservationId: 'late', windowStart: late?.windowStart });
    await release('late');
    const record = await read();
    expect(record.weekly?.used.general).toBe(LIMIT);
    expect(record.tokenCredits).toBe(400_000);
    expect(record.reservedCredits).toBe(0);
  });

  test('concurrent: two late turns over a full day spend exactly their extras', async () => {
    await credits(1_000_000);
    clock(TUE_NOON);
    await consume(LIMIT);
    clock(TUE_2359);
    const a = await reserve('a', 500_000);
    const b = await reserve('b', 500_000);
    clock('2026-12-09T03:10:00Z');
    await consume(LIMIT);
    clock('2026-12-09T03:20:00Z');
    await Promise.all([
      settle(500_000, GENERAL, { reservationId: 'a', windowStart: a?.windowStart }),
      settle(500_000, GENERAL, { reservationId: 'b', windowStart: b?.windowStart }),
    ]);
    await Promise.all([release('a'), release('b')]);
    const record = await read();
    expect(record.weekly?.used.general).toBe(LIMIT);
    expect(record.tokenCredits).toBe(0);
    expect(record.reservedCredits).toBe(0);
  });
});

describe('fences the committee left untested', () => {
  test('m10: a settlement read before midnight and written after the day turned spends no hold', async () => {
    clock(TUE_2359);
    const late = await reserve('late', 10_000);
    clock(TUE_LAST);
    const fired = interleave('findOneAndUpdate', any, async () => {
      clock('2026-12-09T03:00:10Z');
      await reserve('peer', 1);
    });
    await settle(1_000_000, GENERAL, { reservationId: 'late', windowStart: late?.windowStart });
    expect(fired()).toBe(true);
    const record = await read();
    expect(record.weekly?.barStarts?.general).toEqual(new Date(WED_00));
    expect(record.weekly?.used.general).toBe(1_000_000);
    expect(record.weekly?.reserved.general).toBe(1);
  });

  test('m07: a day turn written after a peer opened the day and charged it keeps that charge', async () => {
    clock(TUE_NOON);
    await consume(LIMIT);
    clock(WED_00);
    const fired = interleave(
      'updateOne',
      (_filter, update) =>
        Boolean((update as { $set?: Record<string, unknown> })?.$set?.['weekly.barStarts.general']),
      async () => {
        await consume(700_000);
      },
    );
    expect(await reserve('B', 100_000)).toMatchObject({ reserved: true });
    expect(fired()).toBe(true);
    const record = await read();
    expect(record.weekly?.barStarts?.general).toEqual(new Date(WED_00));
    expect(record.weekly?.used.general).toBe(700_000);
    expect(record.weekly?.reserved.general).toBe(100_000);
  });

  test('r02: a stale daily settlement on Saturday after the switch to weekly drops the closed week', async () => {
    clock('2026-12-11T15:00:00Z');
    await consume(500_000);
    clock(FRI_2359);
    const late = await reserve('late', 10_000);
    policy = weekOnly;
    await reserve('weekly', 1);
    expect((await read()).weekly?.barStarts?.general).toBeUndefined();
    clock(SAT_0030);
    await methods.updateBalance({
      user,
      incrementValue: -300_000,
      weekly: {
        policy: daily,
        model: GENERAL,
        reservationId: 'late',
        windowStart: late?.windowStart,
      },
    });
    await reserve('saturday', 1);
    const record = await read();
    expect(record.weekly?.windowStart).toEqual(new Date(SAT_00));
    expect(record.weekly?.used.general).toBe(0);
  });

  test('q21: a release read before midnight and written after a peer refilled the day', async () => {
    clock(TUE_2359);
    await reserve('old', 300_000);
    clock(TUE_LAST);
    const fired = interleave(
      'updateOne',
      (_filter, update) => Boolean((update as { $pull?: unknown })?.$pull),
      async () => {
        clock('2026-12-09T03:00:10Z');
        await reserve('today', 300_000);
      },
    );
    await release('old');
    expect(fired()).toBe(true);
    expect((await read()).weekly?.reserved.general).toBe(300_000);
  });

  test("q06/q17: an expired hold of the old image stops counting against today's day", async () => {
    clock('2026-12-09T15:00:00Z');
    expect(
      await base.reserve(
        {
          user,
          reservationId: 'old',
          amount: 1_500_000,
          model: GENERAL,
          weekly: oldImage,
          expiresAt: new Date(Date.now() + 10 * 60000),
        } as never,
        oldImage,
      ),
    ).toMatchObject({ reserved: true });
    clock('2026-12-09T15:11:00Z');
    expect(await reserve('new', 1_900_000)).toMatchObject({ reserved: true });
    const listed = await methods.findBalanceByUser(user, { includeReservedCredits: true });
    expect(listed?.weekly?.reserved.general).toBe(1_900_000);
  });

  test('q22: the listed balance leaves an expired hold out of the reservation', async () => {
    clock('2026-12-09T15:00:00Z');
    await reserve('short', 700_000, GENERAL, policy, 1);
    await reserve('long', 200_000);
    clock('2026-12-09T15:02:00Z');
    const listed = await methods.findBalanceByUser(user, { includeReservedCredits: true });
    expect(listed?.weekly?.reserved.general).toBe(200_000);
  });

  test('q10: a week opened by a settlement does not turn a weekly-mode bar daily', async () => {
    policy = weekOnly;
    clock('2026-12-11T15:00:00Z');
    await consume(900_000);
    policy = daily;
    clock(SAT_0030);
    await consume(100, GENERAL, daily);
    const record = await read();
    expect(record.weekly?.windowStart).toEqual(new Date(SAT_00));
    expect(record.weekly?.barStarts?.general).toBeUndefined();
  });

  test('m22: after the reset weekday moves, a stale week shows no use even on its open day', async () => {
    clock('2026-12-07T15:00:00Z');
    await consume(500_000);
    const monday = weeklyBalanceSchema.parse({
      ...raw,
      windows: { general: 'day' },
      reset: { weekday: 1, hour: 0, tz: 'America/Fortaleza' },
    });
    expect((await view(monday)).general.used).toBe(0);
    policy = monday;
    expect(await reserve('after', 1)).toMatchObject({ reserved: true });
    expect((await read()).weekly?.used.general).toBe(0);
  });
});

describe('the monthly allowance of #664 on the same document', () => {
  test('day turns, the week turn and settlements leave the allowance windows as they were', async () => {
    const allowance = [
      { windowStart: new Date('2026-12-01T03:00:00Z'), used: 120, reserved: 3 },
      { windowStart: new Date('2026-11-01T03:00:00Z'), used: 900, reserved: 1 },
    ];
    await mongoose.models.Balance.updateOne({ user }, { $set: { allowance } });
    clock(TUE_NOON);
    await consume(1_500_000);
    await burst(2, TUE_2359, WED_0030);
    await burst(1, FRI_2359, SAT_0030);
    await reserve('saturday', 1);
    const record = await mongoose.models.Balance.findOne({ user })
      .select('+allowance')
      .lean<IBalance & { allowance?: typeof allowance }>();
    expect(record?.allowance).toEqual(allowance);
  });
});

describe('image rollback while the inventory stays daily (B3)', () => {
  const oldReserve = (id: string, amount: number) =>
    base.reserve(
      {
        user,
        reservationId: id,
        amount,
        model: GENERAL,
        weekly: oldImage,
        expiresAt: new Date(Date.now() + 10 * 60000),
      } as never,
      oldImage,
    );

  test('the old image keeps refusing General until Saturday, not until midnight', async () => {
    clock(TUE_NOON);
    await consume(LIMIT);
    for (const at of [TUE_NOON, WED_0030, '2026-12-10T15:00:00Z', '2026-12-11T15:00:00Z']) {
      clock(at);
      expect(await oldReserve(`r-${at}`, 1)).toMatchObject({ reserved: false });
    }
    clock(SAT_0030);
    expect(await oldReserve('saturday', 1)).toMatchObject({ reserved: true });
  });
});
