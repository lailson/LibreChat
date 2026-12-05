import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { weeklyBalanceSchema } from 'librechat-data-provider';
import type { TWeeklyBalanceConfig } from 'librechat-data-provider';
import type { IBalance } from '~/types';
import { balanceAdmission, weeklyUsageView } from '~/utils/admission';
import { matchModelName, findMatchingPattern } from './test-helpers';
import { createTransactionMethods } from './transaction';
import { createModels } from '~/models';
import { createTxMethods } from './tx';

const PREMIUM = 'anthropic/claude-opus-4.6';
const LIMIT = 2_000_000;

const daily = weeklyBalanceSchema.parse({
  enabled: true,
  general: LIMIT,
  premium: LIMIT,
  premiumModels: [PREMIUM],
  windows: { general: 'day' },
});
const weekOnly = weeklyBalanceSchema.parse({
  enabled: true,
  general: 4_000_000,
  premium: LIMIT,
  premiumModels: [PREMIUM],
});

let policy: TWeeklyBalanceConfig = daily;
const pricing = createTxMethods(mongoose, { matchModelName, findMatchingPattern });
const methods = createTransactionMethods(mongoose, pricing, { resolvePolicy: async () => policy });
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
const consume = (amount: number, model?: string) =>
  methods.updateBalance({ user, incrementValue: -amount, weekly: { policy, model } });
const reserve = (id: string, amount: number, model = 'gpt-5.4-mini') =>
  methods.reserveBalance({
    user,
    reservationId: id,
    amount,
    model,
    weekly: policy,
    expiresAt: new Date(Date.now() + 10 * 60000),
  });
const view = async () => weeklyUsageView(await read(), policy, new Date());

/** Wednesday 2026-12-09 in Fortaleza (UTC-3); the week started Saturday 2026-12-05 03:00Z. */
const WED_NOON = '2026-12-09T15:00:00Z';
const WED_LAST_SECOND = '2026-12-10T02:59:59Z';
const THU_MIDNIGHT = '2026-12-10T03:00:00Z';

describe('daily General bar', () => {
  test('23:59:59 still counts today; 00:00 starts a new day at zero without accumulating', async () => {
    clock(WED_NOON);
    await consume(1_500_000);
    clock(WED_LAST_SECOND);
    expect((await view()).general).toMatchObject({ used: 1_500_000, limit: LIMIT });
    expect((await view()).general.resetsAt).toEqual(new Date(THU_MIDNIGHT));

    clock(THU_MIDNIGHT);
    expect((await view()).general).toMatchObject({ used: 0, reserved: 0 });
    expect(await reserve('today', LIMIT)).toMatchObject({ reserved: true });
    const record = await read();
    expect(record.weekly?.used.general).toBe(0);
    expect(record.weekly?.reserved.general).toBe(LIMIT);
    expect(balanceAdmission(record, { weekly: policy, bar: 'general', amount: 1 }).available).toBe(
      0,
    );
  });

  test('a fully used day leaves exactly one day of General the next day', async () => {
    clock(WED_NOON);
    await consume(LIMIT);
    expect(await reserve('blocked', 1)).toMatchObject({ reserved: false });
    clock(THU_MIDNIGHT);
    const decision = balanceAdmission(await read(), { weekly: policy, bar: 'general', amount: 1 });
    expect(decision.available).toBe(LIMIT);
    expect(decision.windowStart).toEqual(new Date(THU_MIDNIGHT));
  });

  test('Premium keeps the week across days and turns only on Saturday 00:00', async () => {
    clock(WED_NOON);
    await consume(700_000, PREMIUM);
    await consume(100, 'gpt-5.4-mini');
    clock(THU_MIDNIGHT);
    await consume(300_000, PREMIUM);
    expect((await view()).premium).toMatchObject({ used: 1_000_000 });
    expect((await view()).premium.resetsAt).toEqual(new Date('2026-12-12T03:00:00Z'));
    expect((await read()).weekly?.used.premium).toBe(1_000_000);

    clock('2026-12-12T02:59:59Z');
    expect((await view()).premium).toMatchObject({ used: 1_000_000 });
    clock('2026-12-12T03:00:00Z');
    expect((await view()).premium).toMatchObject({ used: 0 });
    expect((await view()).general).toMatchObject({ used: 0 });
  });

  test('a turn of the month is a turn of the day', async () => {
    clock('2026-12-31T20:00:00Z');
    await consume(900_000);
    clock('2027-01-01T02:59:59Z');
    expect((await view()).general.used).toBe(900_000);
    clock('2027-01-01T03:00:00Z');
    expect((await view()).general.used).toBe(0);
    await consume(10);
    expect((await read()).weekly?.used.general).toBe(10);
  });

  test('a General hold settled after another request opened the new day is charged to today', async () => {
    clock('2026-12-10T02:59:00Z');
    expect(await reserve('late', 500_000)).toMatchObject({ reserved: true });
    expect(await reserve('premium-late', 200_000, PREMIUM)).toMatchObject({ reserved: true });

    clock('2026-12-10T03:00:30Z');
    expect(await reserve('thursday', 1)).toMatchObject({ reserved: true });
    expect((await read()).weekly?.barStarts?.general).toEqual(new Date(THU_MIDNIGHT));
    await methods.createTransaction({
      user,
      balance: { enabled: true, weekly: policy },
      model: 'gpt-5.4-mini',
      tokenType: 'prompt',
      rawAmount: -400_000,
      reservationId: 'late',
    });
    await methods.createTransaction({
      user,
      balance: { enabled: true, weekly: policy },
      model: PREMIUM,
      tokenType: 'prompt',
      rawAmount: -1,
      reservationId: 'premium-late',
    });
    await methods.releaseBalanceReservation({
      user,
      reservationId: 'late',
      amount: 0,
      bar: 'general',
    });
    await methods.releaseBalanceReservation({
      user,
      reservationId: 'premium-late',
      amount: 0,
      bar: 'premium',
    });
    const record = await read();
    /** Owner's rule (#400 round 2): a closed day's debit lands in the current day, never dropped. */
    expect(record.weekly?.used.general).toBeGreaterThan(0);
    expect(record.weekly?.reserved.general).toBe(1);
    expect(record.weekly?.reserved.premium).toBe(0);
    expect(record.weekly?.used.premium).toBeGreaterThan(0);
    expect(record.reservations?.map((held) => held.id)).toEqual(['thursday']);
    expect((await view()).general).toMatchObject({
      used: record.weekly?.used.general,
      reserved: 1,
    });
  });

  test('a General hold settled before anything opens the new day is charged to the new day', async () => {
    clock('2026-12-10T02:59:00Z');
    await reserve('late', 500_000);
    clock('2026-12-10T03:00:30Z');
    await methods.createTransaction({
      user,
      balance: { enabled: true, weekly: policy },
      model: 'gpt-5.4-mini',
      tokenType: 'prompt',
      rawAmount: -400_000,
      reservationId: 'late',
    });
    const record = await read();
    /** Owner's rule (#400 round 3): the settlement itself opens the day it lands in. */
    expect(record.weekly?.barStarts?.general).toEqual(new Date(THU_MIDNIGHT));
    expect(record.weekly?.used.general).toBeGreaterThan(0);
    expect((await view()).general).toMatchObject({
      used: record.weekly?.used.general,
      reserved: 0,
    });
  });

  test('switching a weekly General to daily starts today at zero and keeps the Premium week', async () => {
    policy = weekOnly;
    clock('2026-12-07T15:00:00Z');
    await consume(3_000_000);
    await consume(1_200_000, PREMIUM);

    policy = daily;
    clock(WED_NOON);
    expect((await view()).general).toMatchObject({ used: 0 });
    expect((await view()).premium).toMatchObject({ used: 1_200_000 });
    expect(await reserve('first-daily', 100)).toMatchObject({ reserved: true });
    const record = await read();
    expect(record.weekly?.used.general).toBe(0);
    expect(record.weekly?.used.premium).toBe(1_200_000);
    expect(record.weekly?.windowStart).toEqual(new Date('2026-12-05T03:00:00Z'));
  });

  test('switching back to weekly keeps counting General in the current week', async () => {
    clock(WED_NOON);
    await consume(500_000);
    policy = weekOnly;
    clock('2026-12-10T15:00:00Z');
    await consume(100);
    expect((await view()).general.used).toBe(500_100);
    expect(await reserve('weekly-again', 10)).toMatchObject({ reserved: true });
  });

  test('the admin reset of General applies to today, not to a stale day', async () => {
    clock(WED_NOON);
    await consume(1_000_000);
    clock(THU_MIDNIGHT);
    const result = await methods.resetWindow({
      user,
      bar: 'general',
      reason: 'approved',
      actor: 'admin',
      operationId: 'reset-thursday',
    });
    expect(result).toMatchObject({ ok: true, value: { applied: false } });
    expect((await view()).general.used).toBe(0);
  });
});

describe('weekly-only config', () => {
  test('never writes per-bar window state', async () => {
    policy = weekOnly;
    clock(WED_NOON);
    await reserve('one', 100);
    await consume(50);
    await methods.releaseBalanceReservation({
      user,
      reservationId: 'one',
      amount: 0,
      bar: 'general',
    });
    clock(THU_MIDNIGHT);
    await consume(25);
    const record = await read();
    expect(record.weekly).not.toHaveProperty('barStarts');
    expect(record.weekly?.used.general).toBe(75);
    expect(record.weekly?.windowStart).toEqual(new Date('2026-12-05T03:00:00Z'));
  });
});
