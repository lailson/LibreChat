/**
 * The turn of the day under load, settlement with the context production builds, mode switches
 * and mixed versions (#400 round 2). Scenarios C1-C10 and S3 come from the committee's probes
 * (Fable), rewritten as assertions; synthetic data, controlled clock, mongodb-memory-server.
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
/** Runs once inside the next admin reset, after it took its instant and before it reads. */
let duringReset: (() => Promise<void>) | undefined;
const pricing = createTxMethods(mongoose, { matchModelName, findMatchingPattern });
const methods = createTransactionMethods(mongoose, pricing, {
  resolvePolicy: async () => {
    const hook = duringReset;
    duringReset = undefined;
    await hook?.();
    return policy;
  },
});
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
  duringReset = undefined;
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
const consume = (amount: number, model?: string, p: TWeeklyBalanceConfig = policy) =>
  methods.updateBalance({ user, incrementValue: -amount, weekly: { policy: p, model } });
const reserve = (id: string, amount: number, model = GENERAL, p: TWeeklyBalanceConfig = policy) =>
  methods.reserveBalance({
    user,
    reservationId: id,
    amount,
    model,
    weekly: p,
    expiresAt: new Date(Date.now() + 10 * 60000),
  });
const release = (id: string, bar: 'general' | 'premium', amount = 0) =>
  methods.releaseBalanceReservation({ user, reservationId: id, amount, bar });
const view = async () => weeklyUsageView(await read(), policy, new Date());
const ledger = async () =>
  (await mongoose.models.Transaction.find({ user }).lean<{ tokenValue: number }[]>()).reduce(
    (sum, row) => sum + Math.abs(row.tokenValue),
    0,
  );

/** Pauses the first balance write that matches and runs `during` before letting it through. */
function interleave(
  match: (filter: unknown, update: unknown) => boolean,
  during: () => Promise<void>,
) {
  const Balance = mongoose.models.Balance;
  const original = Balance.updateOne.bind(Balance) as (...args: unknown[]) => Promise<unknown>;
  let fired = false;
  jest.spyOn(Balance, 'updateOne').mockImplementation(((
    filter: unknown,
    update: unknown,
    ...rest: unknown[]
  ) => {
    if (!fired && match(filter, update)) {
      fired = true;
      return (async () => {
        await during();
        return original(filter, update, ...rest);
      })();
    }
    return original(filter, update, ...rest);
  }) as never);
  return () => fired;
}
const pushes = (id: string) => (_filter: unknown, update: unknown) =>
  (update as { $push?: { reservations?: { id?: string } } })?.$push?.reservations?.id === id;

/** Wednesday 2026-12-09 in Fortaleza (UTC-3); the week started Saturday 2026-12-05 03:00Z. */
const WED_NOON = '2026-12-09T15:00:00Z';
const WED_LAST = '2026-12-10T02:59:59.900Z';
const THU_00 = '2026-12-10T03:00:00Z';

describe('admission at the turn of the day', () => {
  test('C1: 25 simultaneous admissions at 00:00 after an exhausted day hold one day, not more', async () => {
    clock(WED_NOON);
    await consume(LIMIT);
    await consume(1_900_000, PREMIUM);
    clock(THU_00);
    const results = await Promise.all([
      ...Array.from({ length: 20 }, (_, i) => reserve(`g${i}`, 300_000)),
      ...Array.from({ length: 5 }, (_, i) => reserve(`p${i}`, 60_000, PREMIUM)),
    ]);
    const record = await read();
    expect(results.slice(0, 20).filter((result) => result?.reserved)).toHaveLength(7);
    expect(record.weekly?.used.general).toBe(0);
    expect(record.weekly?.reserved.general).toBe(LIMIT);
    expect(record.weekly?.used.premium).toBe(1_900_000);
    expect(record.weekly?.reserved.premium).toBe(100_000);
  });

  test('C2: a read at 23:59:59.9 that writes after a peer opened the day cannot overfill it', async () => {
    clock(WED_NOON);
    await consume(1_900_000);
    clock(WED_LAST);
    let peer: unknown;
    const fired = interleave(pushes('A'), async () => {
      clock(THU_00);
      peer = await reserve('B', 1_950_000);
    });
    await reserve('A', 100_000);
    const record = await read();
    expect(fired()).toBe(true);
    expect(peer).toMatchObject({ reserved: true });
    expect(record.weekly?.used.general).toBe(0);
    expect(record.weekly?.reserved.general).toBeLessThanOrEqual(LIMIT);
  });

  test('a hold read before midnight and written after a peer opened the day is dated today', async () => {
    clock(WED_NOON);
    await consume(1, PREMIUM);
    clock(WED_LAST);
    const fired = interleave(pushes('A'), async () => {
      clock(THU_00);
      await reserve('peer', 1, PREMIUM);
    });
    const admitted = await reserve('A', 100_000);
    expect(fired()).toBe(true);
    expect(admitted?.windowStart).toEqual(new Date(THU_00));
    const record = await read();
    expect(record.reservations?.find((held) => held.id === 'A')?.weekly?.windowStart).toEqual(
      new Date(THU_00),
    );
    expect(record.weekly?.reserved.general).toBe(100_000);
  });

  test('C3: a peer whose clock is behind still admits the weekly Premium bar (ahead per bar)', async () => {
    clock(WED_NOON);
    await consume(100_000, PREMIUM);
    clock(THU_00);
    await reserve('opened', 1);
    clock(WED_LAST);
    expect(await reserve('general-late', 100)).toMatchObject({ reserved: false });
    expect(await reserve('premium-late', 100, PREMIUM)).toMatchObject({
      reserved: true,
      bar: 'premium',
    });
    const record = await read();
    expect(record.weekly?.barStarts?.general).toEqual(new Date(THU_00));
    expect(record.weekly?.reserved.premium).toBe(100);
  });
});

describe('a turn in flight at midnight (owner decision B2)', () => {
  /** A hold admitted 23:59, three agent steps of 1M settled after 00:00 with the turn's context. */
  const lateTurn = async (p: TWeeklyBalanceConfig, before: string, after: string) => {
    policy = p;
    clock(before);
    const late = await reserve('late', 10_000);
    clock(after);
    await reserve('next', 1);
    for (let i = 0; i < 3; i++) {
      await methods.updateBalance({
        user,
        incrementValue: -1_000_000,
        weekly: {
          policy: p,
          model: GENERAL,
          reservationId: 'late',
          windowStart: late?.windowStart,
        },
      });
    }
    await release('late', 'general');
    return read();
  };

  test('C4a: a daily bar charges the closed day to the current one instead of dropping it', async () => {
    const record = await lateTurn(daily, '2026-12-10T02:59:00Z', '2026-12-10T03:00:30Z');
    expect(record.weekly?.barStarts?.general).toEqual(new Date(THU_00));
    expect(record.weekly?.used.general).toBe(3_000_000);
    expect(record.weekly?.reserved.general).toBe(1);
    expect((await view()).general.used).toBe(3_000_000);
  });

  test('C4c: past the daily limit the late debit spends extra credits', async () => {
    await mongoose.models.Balance.updateOne({ user }, { $set: { tokenCredits: 5_000_000 } });
    const record = await lateTurn(daily, '2026-12-10T02:59:00Z', '2026-12-10T03:00:30Z');
    const spentExtra = 5_000_000 - (record.tokenCredits ?? 0);
    expect((record.weekly?.used.general ?? 0) + spentExtra).toBe(3_000_000);
    expect(spentExtra).toBeGreaterThan(0);
  });

  test('C4w: the weekly bar keeps the rule it had before #665 (closed week is not charged)', async () => {
    const record = await lateTurn(weekOnly, '2026-12-12T02:59:00Z', '2026-12-12T03:00:30Z');
    expect(record.weekly?.windowStart).toEqual(new Date('2026-12-12T03:00:00Z'));
    expect(record.weekly?.used.general).toBe(0);
    expect(record.weekly).not.toHaveProperty('barStarts');
  });
});

describe('admin reset at the turn', () => {
  test('C5a: a reset whose write lands after the day turned is refused and keeps today', async () => {
    clock(WED_NOON);
    await consume(1_500_000);
    clock(WED_LAST);
    const fired = interleave(
      (_filter, update) =>
        Boolean((update as { $push?: Record<string, unknown> })?.$push?.['weekly.resets']),
      async () => {
        clock(THU_00);
        await consume(1_500_000);
      },
    );
    const result = await methods.resetWindow({
      user,
      bar: 'general',
      reason: 'approved',
      actor: 'admin',
      operationId: 'r1',
    });
    expect(fired()).toBe(true);
    expect(result).toMatchObject({ ok: false, error: { code: 'WINDOW_MISMATCH' } });
    expect((await read()).weekly?.used.general).toBe(1_500_000);
  });

  test("a reset started 23:59:59 that reads after a peer opened the day leaves today's use", async () => {
    clock(WED_NOON);
    await consume(1_000_000);
    clock(WED_LAST);
    duringReset = async () => {
      clock(THU_00);
      await consume(700_000);
    };
    const result = await methods.resetWindow({
      user,
      bar: 'general',
      reason: 'approved',
      actor: 'admin',
      operationId: 'r2',
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'WINDOW_MISMATCH' } });
    const record = await read();
    expect(record.weekly?.barStarts?.general).toEqual(new Date(THU_00));
    expect(record.weekly?.used.general).toBe(700_000);
  });
});

describe('settlement with the context production builds (weeklyChargeContext)', () => {
  /** The turn's charge carries the PRIMARY hold's window and one hold per bar. */
  const turn = async (p: TWeeklyBalanceConfig, at: string, primaryModel: string, used: string) => {
    policy = p;
    clock(at);
    const other = primaryModel === PREMIUM ? GENERAL : PREMIUM;
    const primary = await reserve('primary', 10_000, primaryModel);
    const connected = await reserve('connected', 10_000, other);
    const charge: WeeklyCharge = {
      policy: p,
      reservationId: 'primary',
      windowStart: primary?.windowStart,
      barReservations: { [primary!.bar!]: 'primary', [connected!.bar!]: 'connected' },
    };
    for (let i = 0; i < 5; i++) {
      await methods.createTransaction({
        user,
        balance: { enabled: true, weekly: p },
        model: used,
        tokenType: 'completion',
        rawAmount: -100_000,
        weekly: charge,
      } as never);
    }
    return { record: await read(), spent: await ledger() };
  };

  test('C7a: a General agent whose subagent runs Premium charges the Premium week', async () => {
    const { record, spent } = await turn(daily, WED_NOON, GENERAL, PREMIUM);
    expect(spent).toBeGreaterThan(0);
    expect(record.weekly?.used.premium).toBe(spent);
    expect(record.weekly?.used.general).toBe(0);
    /** The usage spent the Premium hold, not a hold of the other bar. */
    expect(record.weekly?.reserved.premium).toBe(0);
  });

  test('C7b: a Premium agent whose turn runs a General model charges the General day', async () => {
    const { record, spent } = await turn(daily, WED_NOON, PREMIUM, GENERAL);
    expect(spent).toBeGreaterThan(0);
    expect(record.weekly?.used.general).toBe(spent);
    expect(record.weekly?.used.premium).toBe(0);
    expect(record.weekly?.reserved.general).toBe(0);
  });

  test('C7c/C7d: Saturday and a weekly-only policy charge the same way', async () => {
    const saturday = await turn(daily, '2026-12-05T15:00:00Z', GENERAL, PREMIUM);
    expect(saturday.record.weekly?.used.premium).toBe(saturday.spent);
  });

  test('C7d: weekly-only policy, Wednesday', async () => {
    const weekly = await turn(weekOnly, WED_NOON, GENERAL, PREMIUM);
    expect(weekly.record.weekly?.used.premium).toBe(weekly.spent);
  });

  test('C7f: a model of the other bar without its own hold (title, tool) is still charged', async () => {
    clock(WED_NOON);
    const primary = await reserve('primary', 10_000, PREMIUM);
    for (let i = 0; i < 5; i++) {
      await methods.createTransaction({
        user,
        balance: { enabled: true, weekly: policy },
        model: GENERAL,
        tokenType: 'completion',
        rawAmount: -100_000,
        weekly: { policy, reservationId: 'primary', windowStart: primary?.windowStart },
      } as never);
    }
    const spent = await ledger();
    expect(spent).toBeGreaterThan(0);
    expect((await read()).weekly?.used.general).toBe(spent);
  });
});

test('C7g: a Premium model without its own hold in a General turn is charged to the Premium week', async () => {
  clock(WED_NOON);
  const primary = await reserve('primary', 10_000, GENERAL);
  await methods.createTransaction({
    user,
    balance: { enabled: true, weekly: policy },
    model: PREMIUM,
    tokenType: 'completion',
    rawAmount: -100_000,
    weekly: { policy, reservationId: 'primary', windowStart: primary?.windowStart },
  } as never);
  const spent = await ledger();
  expect(spent).toBeGreaterThan(0);
  expect((await read()).weekly?.used.premium).toBe(spent);
});

describe('release in the current day', () => {
  test('C9: releasing a hold of today returns its reservation', async () => {
    clock(WED_NOON);
    await reserve('held', 500_000);
    expect((await read()).weekly?.reserved.general).toBe(500_000);
    await release('held', 'general', 500_000);
    expect((await read()).weekly?.reserved.general).toBe(0);
    expect((await view()).general.reserved).toBe(0);
  });
});

describe('switching modes', () => {
  test('C10: back to weekly with a daily hold in flight admits only what the week has left', async () => {
    clock(WED_NOON);
    await consume(500_000);
    await reserve('daily-hold', 300_000);
    policy = weekOnly;
    expect(await reserve('w1', 100_000)).toMatchObject({ reserved: true });
    expect((await read()).weekly?.barStarts?.general).toBeUndefined();
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => reserve(`w${i + 2}`, 400_000)),
    );
    const record = await read();
    expect(results.filter((result) => result?.reserved)).toHaveLength(9);
    expect((record.weekly?.used.general ?? 0) + (record.weekly?.reserved.general ?? 0)).toBe(
      4_000_000,
    );
  });

  test('B4: a settlement still carrying the daily policy never reopens a day over weekly use', async () => {
    clock(WED_NOON);
    await consume(1_200_000);
    const late = await reserve('late', 10_000);
    policy = weekOnly;
    await reserve('weekly', 1);
    expect((await read()).weekly?.barStarts?.general).toBeUndefined();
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
    await consume(50_000, GENERAL, daily);
    const record = await read();
    expect(record.weekly?.barStarts?.general).toBeUndefined();
    expect(record.weekly?.used.general).toBe(1_550_000);
    expect((await view()).general.used).toBe(1_550_000);
  });

  test("B4': a settlement still carrying the weekly policy never drops today's day", async () => {
    clock(WED_NOON);
    await consume(800_000);
    await consume(100_000, GENERAL, weekOnly);
    expect((await read()).weekly?.barStarts?.general).toEqual(new Date('2026-12-09T03:00:00Z'));
    expect(await reserve('after', 1)).toMatchObject({ reserved: true });
    expect((await read()).weekly?.used.general).toBe(900_000);
  });

  test('a settlement that opens the week keeps a daily bar daily', async () => {
    clock('2026-12-11T15:00:00Z');
    await consume(500_000);
    clock('2026-12-12T03:00:10Z');
    await consume(300_000);
    const record = await read();
    expect(record.weekly?.windowStart).toEqual(new Date('2026-12-12T03:00:00Z'));
    expect(record.weekly?.barStarts?.general).toEqual(new Date('2026-12-12T03:00:00Z'));
    expect(await reserve('saturday', 1)).toMatchObject({ reserved: true });
    expect((await read()).weekly?.used.general).toBe(300_000);
  });

  test('B5: switching to daily on a Saturday starts General at zero and keeps the Premium week', async () => {
    policy = weekOnly;
    clock('2026-12-05T13:00:00Z');
    await consume(1_000_000);
    await consume(700_000, PREMIUM);
    policy = daily;
    clock('2026-12-05T15:00:00Z');
    expect((await view()).general.used).toBe(0);
    expect(await reserve('first-daily', 100)).toMatchObject({ reserved: true });
    const record = await read();
    expect(record.weekly?.barStarts?.general).toEqual(new Date('2026-12-05T03:00:00Z'));
    expect(record.weekly?.used.general).toBe(0);
    expect(record.weekly?.used.premium).toBe(700_000);
    expect(await reserve('rest', LIMIT)).toMatchObject({ reserved: true });
  });
});

describe('mixed versions (an image without daily bars on the same document)', () => {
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

  test("C8a: this image counts the old image's week hold instead of zeroing it", async () => {
    clock(WED_NOON);
    expect(await reserve('new-1', 1_500_000)).toMatchObject({ reserved: true });
    /** The old image reconciles by the week and admits over the day hold: its excess. */
    expect(await oldReserve('old-1', 1_500_000)).toMatchObject({ reserved: true });
    expect(await reserve('new-2', 400_000)).toMatchObject({ reserved: false });
    const record = await read();
    expect(record.weekly?.reserved.general).toBe(3_000_000);
  });
});
