import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { weeklyBalanceSchema, weekWindow } from 'librechat-data-provider';
import type { IBalance } from '~/types';
import { matchModelName, findMatchingPattern } from './test-helpers';
import { createTransactionMethods } from './transaction';
import { createModels } from '~/models';
import { createTxMethods } from './tx';

const policy = weeklyBalanceSchema.parse({
  enabled: true,
  general: 100,
  premium: 50,
  premiumModels: ['anthropic/claude-opus-4.6'],
});
const balance = { enabled: true, weekly: policy };
const pricing = createTxMethods(mongoose, { matchModelName, findMatchingPattern });
const methods = createTransactionMethods(mongoose, pricing);
let mongo: MongoMemoryServer;
let user: string;
beforeAll(async () => {
  createModels(mongoose);
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  user = new mongoose.Types.ObjectId().toString();
  await mongoose.models.Balance.create({ user, tokenCredits: 0 });
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
const read = async () => {
  const record = await mongoose.models.Balance.findOne({ user })
    .select('+weekly +reservations +reservedCredits')
    .lean<IBalance>();
  if (!record?.weekly || !record.reservations) {
    throw new Error('Expected a persisted weekly balance');
  }
  const reservations = record.reservations.map((held) => {
    if (!held.weekly) {
      throw new Error('Expected a weekly reservation');
    }
    return { ...held, weekly: held.weekly };
  });
  return { ...record, weekly: record.weekly, reservations };
};
const reserve = (id: string, amount = 25, model = 'gpt-5.4-mini') =>
  methods.reserveBalance({
    user,
    reservationId: id,
    amount,
    model,
    weekly: policy,
    expiresAt: new Date(Date.now() + 60000),
  });

test('reserves and releases a weekly-only request without extra credits', async () => {
  expect(await reserve('one')).toMatchObject({ reserved: true });
  expect((await read()).reservations).toMatchObject([
    { id: 'one', amount: 0, weekly: { amount: 25, bar: 'general' } },
  ]);
  await methods.releaseBalanceReservation({ user, reservationId: 'one', amount: 0 });
  expect((await read()).reservations).toEqual([]);
  expect((await read()).weekly.reserved.general).toBe(0);
});

test('parallel admission never reserves more than the weekly limit', async () => {
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => reserve(String(i))));
  expect(results.filter((result) => result?.reserved)).toHaveLength(4);
  expect((await read()).weekly.reserved.general).toBe(100);
});

test('falls back to configured limits and never lets extra credits buy premium', async () => {
  await mongoose.models.Balance.updateOne({ user }, { tokenCredits: 1000 });
  expect(await reserve('premium', 51, 'anthropic/claude-opus-4.6')).toMatchObject({
    reserved: false,
  });
});

test('normalizes premium IDs using the same price key on both sides', async () => {
  expect(await reserve('premium', 20, 'CLAUDE-OPUS-4.6')).toMatchObject({ reserved: true });
  expect((await read()).reservations[0].weekly.bar).toBe('premium');
});

test('settles in the admitted window and does not charge the next window', async () => {
  await reserve('one');
  const held = (await read()).reservations[0];
  const next = new Date(held.weekly.windowStart.getTime() + 7 * 86400000);
  await mongoose.models.Balance.updateOne({ user }, { 'weekly.windowStart': next });
  await methods.createTransaction({
    user,
    balance,
    model: 'gpt-5.4-mini',
    tokenType: 'prompt',
    rawAmount: -10,
    reservationId: 'one',
  });
  expect((await read()).weekly.used.general).toBe(0);
  expect((await read()).tokenCredits).toBe(0);
});

test('reset is audited, bounded and never creates credits', async () => {
  await reserve('one');
  const windowStart = weekWindow(new Date(), policy.reset.tz, 6, 0).windowStart;
  await mongoose.models.Balance.updateOne({ user }, { 'weekly.used.general': 40 });
  const request = {
    user,
    bar: 'general' as const,
    reason: 'approved',
    actor: 'admin',
    weekly: policy,
    windowStart,
    operationId: 'reset-one',
  };
  expect(await methods.resetWindow(request)).toMatchObject({ ok: true });
  expect(await methods.resetWindow(request)).toMatchObject({ ok: true });
  expect(await methods.resetWindow({ ...request, operationId: 'reset-two' })).toMatchObject({
    ok: false,
    error: { code: 'weekly_reset_limit' },
  });
  const stored = await read();
  expect(stored.weekly.used.general).toBe(0);
  expect(stored.weekly.resets).toHaveLength(1);
  expect(stored.tokenCredits).toBe(0);
  expect(
    await mongoose.models.Transaction.find({ user, tokenType: 'weekly-reset' }).lean(),
  ).toMatchObject([{ tokenValue: 0, rawAmount: 0 }]);
});

test('a reset addressed to yesterday cannot reset a newer window', async () => {
  await reserve('one');
  const windowStart = new Date((await read()).weekly.windowStart.getTime() - 7 * 86400000);
  expect(
    await methods.resetWindow({
      user,
      bar: 'both',
      reason: 'late',
      actor: 'admin',
      weekly: policy,
      windowStart,
      operationId: 'late',
    }),
  ).toMatchObject({ ok: false, error: { code: 'weekly_window_changed' } });
});

test('soft limits sum all admitted real usage and refuse subsequent admissions', async () => {
  const admitted = await Promise.all(Array.from({ length: 4 }, (_, i) => reserve(String(i), 20)));
  expect(admitted.every((result) => result?.reserved)).toBe(true);
  await Promise.all(
    admitted.map((_, i) =>
      methods.updateBalance({
        user,
        incrementValue: -40,
        weekly: { policy, reservationId: String(i) },
      }),
    ),
  );
  expect((await read()).weekly.used.general).toBe(160);
  expect((await read()).weekly.reserved.general).toBe(0);
  await Promise.all(
    admitted.map((_, i) =>
      methods.releaseBalanceReservation({ user, reservationId: String(i), amount: 0 }),
    ),
  );
  expect((await read()).reservations).toEqual([]);
  expect(await reserve('after')).toMatchObject({ reserved: false });
});

test('admits forty funded concurrent requests and settles every actual charge once', async () => {
  const admitted = await Promise.all(Array.from({ length: 40 }, (_, i) => reserve(String(i), 1)));
  expect(admitted.filter((result) => result?.reserved)).toHaveLength(40);
  await Promise.all(
    admitted.map((_, i) =>
      methods.updateBalance({
        user,
        incrementValue: -4,
        weekly: { policy, reservationId: String(i) },
      }),
    ),
  );
  expect((await read()).weekly.used.general).toBe(160);
  expect((await read()).weekly.reserved.general).toBe(0);
});

test('reservation racing consumption respects capacity and settles admitted usage', async () => {
  await reserve('first', 40);
  const [racing] = await Promise.all([
    reserve('racing', 60),
    methods.updateBalance({
      user,
      incrementValue: -100,
      weekly: { policy, reservationId: 'first' },
    }),
  ]);
  const stored = await read();
  expect(stored.weekly.used.general).toBe(100);
  expect(stored.weekly.reserved.general).toBe(racing?.reserved ? 60 : 0);
  expect(await reserve('after')).toMatchObject({ reserved: false });
  if (racing?.reserved) {
    await methods.updateBalance({
      user,
      incrementValue: -75,
      weekly: { policy, reservationId: 'racing' },
    });
  }
  expect((await read()).weekly.used.general).toBe(racing?.reserved ? 175 : 100);
  expect((await read()).weekly.reserved.general).toBe(0);
});

test('a zero-cost new request cannot bypass an exhausted bar', async () => {
  await reserve('first');
  await methods.updateBalance({
    user,
    incrementValue: -100,
    weekly: { policy, reservationId: 'first' },
  });
  expect(await reserve('zero', 0)).toMatchObject({ reserved: false });
});

test('reset racing consumption is linearizable and does not create extra credits', async () => {
  await reserve('first');
  const windowStart = (await read()).weekly.windowStart;
  await Promise.all([
    methods.updateBalance({
      user,
      incrementValue: -40,
      weekly: { policy, reservationId: 'first' },
    }),
    methods.resetWindow({
      user,
      bar: 'both',
      actor: 'admin',
      reason: 'approved',
      weekly: policy,
      windowStart,
      operationId: 'race',
    }),
  ]);
  expect([0, 40]).toContain((await read()).weekly.used.general);
  await methods.updateBalance({
    user,
    incrementValue: -17,
    weekly: { policy, reservationId: 'first' },
  });
  expect([17, 57]).toContain((await read()).weekly.used.general);
  expect((await read()).weekly.resets).toHaveLength(1);
  expect((await read()).tokenCredits).toBe(0);
});

test('rollover clears old usage and resets but a late release cannot subtract new holds', async () => {
  await reserve('old');
  const old = await read();
  const previous = new Date(old.weekly.windowStart.getTime() - 7 * 86400000);
  await mongoose.models.Balance.updateOne(
    { user },
    {
      $set: {
        'weekly.windowStart': previous,
        'weekly.used.general': 99,
        'reservations.0.weekly.windowStart': previous,
        'weekly.resets': [
          { at: previous, actor: 'admin', reason: 'old', bar: 'both', windowStart: previous },
        ],
      },
    },
  );
  expect(await reserve('new')).toMatchObject({ reserved: true });
  await methods.releaseBalanceReservation({ user, reservationId: 'old', amount: 0 });
  expect((await read()).weekly).toMatchObject({
    used: { general: 0 },
    reserved: { general: 25 },
    resets: [],
  });
});

test('an expired admission keeps its original window through explicit settlement context', async () => {
  const admission = await reserve('old');
  const previous = new Date(admission!.windowStart!.getTime() - 7 * 86400000);
  await methods.releaseBalanceReservation({ user, reservationId: 'old', amount: 0 });
  await methods.updateBalance({
    user,
    incrementValue: -20,
    weekly: { policy, windowStart: previous, reservationId: 'old' },
  });
  expect((await read()).weekly.used.general).toBe(0);
});

test('extra credit is held and spent only for general overflow', async () => {
  await mongoose.models.Balance.updateOne({ user }, { tokenCredits: 50 });
  await reserve('mixed', 120);
  expect((await read()).reservations[0]).toMatchObject({ amount: 20, weekly: { amount: 100 } });
  await methods.updateBalance({
    user,
    incrementValue: -130,
    weekly: { policy, reservationId: 'mixed' },
  });
  expect((await read()).tokenCredits).toBe(20);
  expect((await read()).weekly.used.general).toBe(100);
  await methods.releaseBalanceReservation({ user, reservationId: 'mixed', amount: 120 });
  expect((await read()).reservedCredits).toBe(0);
});

test.each([
  ['gpt-5.4-mini', 'openai/GPT-5.4-mini'],
  ['claude-haiku-4-5', 'anthropic/CLAUDE-HAIKU-4-5'],
  ['z-ai/glm-5.3', 'GLM-5.3'],
])(
  'classifies catalog billing identifier %s on admission and settlement',
  async (catalog, transactionModel) => {
    const weekly = { ...policy, premiumModels: [catalog] };
    expect(
      await methods.reserveBalance({
        user,
        reservationId: 'catalog',
        amount: 5,
        model: transactionModel,
        weekly,
        expiresAt: new Date(Date.now() + 60000),
      }),
    ).toMatchObject({ reserved: true, bar: 'premium' });
    await methods.updateBalance({
      user,
      incrementValue: -8,
      weekly: { policy: weekly, model: transactionModel },
    });
    expect((await read()).weekly.used).toEqual({ general: 0, premium: 8 });
  },
);

test('disabled weekly policy follows legacy credits despite stored weekly data', async () => {
  await reserve('weekly');
  await mongoose.models.Balance.updateOne({ user }, { tokenCredits: 100 });
  await methods.createTransaction({
    user,
    balance: { enabled: true, weekly: { ...policy, enabled: false } },
    tokenType: 'prompt',
    rawAmount: -10,
  });
  expect((await read()).tokenCredits).toBe(90);
  expect((await read()).weekly.used.general).toBe(0);
});

test('manual credit adjustments retain their extra-credit meaning with weekly enabled', async () => {
  await reserve('weekly');
  await mongoose.models.Balance.updateOne({ user }, { tokenCredits: 100 });
  await methods.createTransaction({ user, balance, tokenType: 'credits', rawAmount: -10 });
  expect((await read()).tokenCredits).toBe(90);
  expect((await read()).weekly.used.general).toBe(0);
});

test('an old schema can read and debit a document with new weekly fields', async () => {
  await reserve('weekly');
  const Legacy = mongoose.model(
    'LegacyBalance',
    new mongoose.Schema({
      user: mongoose.Schema.Types.ObjectId,
      tokenCredits: Number,
      reservedCredits: Number,
      reservations: [{ id: String, amount: Number, expiresAt: Date }],
    }),
    'balances',
  );
  await mongoose.models.Balance.updateOne({ user }, { tokenCredits: 100 });
  await Legacy.updateOne({ user }, { $inc: { tokenCredits: -10 } });
  expect((await Legacy.findOne({ user }).lean())?.tokenCredits).toBe(90);
  expect((await read()).weekly.reserved.general).toBe(25);
  await Legacy.updateOne({ user }, { $pull: { reservations: { id: 'weekly' } } });
  expect(await reserve('new-image')).toMatchObject({ reserved: true });
  expect((await read()).weekly.reserved.general).toBe(25);
});

test('ordinary and admission reads do not disclose reset audit details', async () => {
  await reserve('one');
  await methods.resetWindow({
    user,
    bar: 'general',
    actor: 'admin',
    reason: 'private',
    weekly: policy,
    windowStart: (await read()).weekly.windowStart,
    operationId: 'private',
  });
  expect(await methods.findBalanceByUser(user)).not.toHaveProperty('weekly');
  const admission = await methods.findBalanceByUser(user, { includeReservedCredits: true });
  expect(JSON.stringify(admission)).not.toContain('private');
});
