import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { weeklyBalanceSchema, weekWindow } from 'librechat-data-provider';
import type { IBalance } from '~/types';
import { removeReservations as legacyRemove } from './__fixtures__/legacyReservations';
import { matchModelName, findMatchingPattern } from './test-helpers';
import { FLEET_MODELS } from './__fixtures__/fleetPricing.fixture';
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
const methods = createTransactionMethods(mongoose, pricing, { resolvePolicy: async () => policy });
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
  await mongoose.models.User.create({ _id: user, email: `${user}@example.test` });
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
  await methods.releaseBalanceReservation({
    user,
    reservationId: 'one',
    amount: 0,
    bar: 'general',
  });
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
  await reserve('premium-full', 50, 'anthropic/claude-opus-4.6');
  expect(await reserve('premium', 1, 'anthropic/claude-opus-4.6')).toMatchObject({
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
  await mongoose.models.Balance.updateOne({ user }, { tokenCredits: 100 });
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
  expect((await read()).tokenCredits).toBe(100);
});

test('reset is audited, bounded and never creates credits', async () => {
  await reserve('one');
  await mongoose.models.Balance.updateOne({ user }, { 'weekly.used.general': 40 });
  const request = {
    user,
    bar: 'general' as const,
    reason: 'approved',
    actor: 'admin',
    operationId: 'reset-one',
  };
  expect(await methods.resetWindow(request)).toMatchObject({ ok: true });
  expect(await methods.resetWindow(request)).toMatchObject({ ok: true });
  await methods.updateBalance({ user, incrementValue: -1, weekly: { policy } });
  expect(await methods.resetWindow({ ...request, operationId: 'reset-two' })).toMatchObject({
    ok: false,
    error: { code: 'RESET_LIMIT_REACHED' },
  });
  const stored = await read();
  expect(stored.weekly.used.general).toBe(1);
  expect(stored.weekly.resets).toHaveLength(1);
  expect(stored.tokenCredits).toBe(0);
  expect(
    await mongoose.models.Transaction.find({ user, tokenType: 'weekly-reset' }).lean(),
  ).toMatchObject([{ tokenValue: 0, rawAmount: 0 }]);
});

test('reset refuses to overwrite a document whose window advanced after its lookup', async () => {
  await reserve('one');
  const current = (await read()).weekly.windowStart;
  await mongoose.models.Balance.updateOne(
    { user },
    { 'weekly.windowStart': new Date(current.getTime() + 7 * 86400000), 'weekly.used.general': 17 },
  );
  expect(
    await methods.resetWindow({
      user,
      bar: 'both',
      reason: 'late',
      actor: 'admin',
      operationId: 'late',
    }),
  ).toMatchObject({ ok: false, error: { code: 'WINDOW_MISMATCH' } });
  expect((await read()).weekly.used.general).toBe(17);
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
      methods.releaseBalanceReservation({
        user,
        reservationId: String(i),
        amount: 0,
        bar: 'general',
      }),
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

test('reset between the settlement read and write cannot lose the new charge', async () => {
  await reserve('first');
  await methods.updateBalance({ user, incrementValue: -10, weekly: { policy } });
  const Balance = mongoose.models.Balance;
  const original = Balance.findOneAndUpdate.bind(Balance);
  let intercepted = false;
  const spy = jest
    .spyOn(Balance, 'findOneAndUpdate')
    .mockImplementation((filter, update, options) => {
      const query = original(filter, update, options);
      query.pre(async () => {
        if (!intercepted) {
          intercepted = true;
          expect(
            await methods.resetWindow({
              user,
              bar: 'both',
              actor: 'admin',
              reason: 'race',
              operationId: 'race',
            }),
          ).toMatchObject({ ok: true });
        }
      });
      return query;
    });
  try {
    await methods.updateBalance({
      user,
      incrementValue: -40,
      weekly: { policy, reservationId: 'first' },
    });
  } finally {
    spy.mockRestore();
  }
  expect((await read()).weekly.used.general).toBe(40);
  await methods.updateBalance({ user, incrementValue: -17, weekly: { policy } });
  expect((await read()).weekly.used.general).toBe(57);
  expect((await read()).weekly.resets).toHaveLength(1);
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
  await methods.releaseBalanceReservation({
    user,
    reservationId: 'old',
    amount: 0,
    bar: 'general',
  });
  expect((await read()).weekly).toMatchObject({
    used: { general: 0 },
    reserved: { general: 25 },
    resets: [],
  });
});

test('an expired admission keeps its original window through explicit settlement context', async () => {
  const admission = await reserve('old');
  const previous = new Date(admission!.windowStart!.getTime() - 7 * 86400000);
  await methods.releaseBalanceReservation({
    user,
    reservationId: 'old',
    amount: 0,
    bar: 'general',
  });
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
  await methods.releaseBalanceReservation({
    user,
    reservationId: 'mixed',
    amount: 120,
    bar: 'general',
  });
  expect((await read()).reservedCredits).toBe(0);
});

test.each([
  ...FLEET_MODELS.map(({ model }) => [model, model]),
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
  const Legacy = mongoose.model<IBalance>(
    'LegacyBalance',
    new mongoose.Schema<IBalance>({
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
  await legacyRemove(Legacy, { user }, [{ id: 'weekly', amount: 0 }]);
  expect(await reserve('new-image')).toMatchObject({ reserved: true });
  expect((await read()).weekly.reserved.general).toBe(25);
});

test('ordinary and admission reads do not disclose reset audit details', async () => {
  await reserve('one');
  await methods.updateBalance({ user, incrementValue: -1, weekly: { policy } });
  await methods.resetWindow({
    user,
    bar: 'general',
    actor: 'admin',
    reason: 'private',
    operationId: 'private',
  });
  expect(await methods.findBalanceByUser(user)).not.toHaveProperty('weekly');
  const admission = await methods.findBalanceByUser(user, { includeReservedCredits: true });
  expect(JSON.stringify(admission)).not.toContain('private');
});

test('review: admits a prompt larger than the remaining five percent', async () => {
  await reserve('first', 1);
  await methods.updateBalance({ user, incrementValue: -95, weekly: { policy } });
  await methods.releaseBalanceReservation({
    user,
    reservationId: 'first',
    amount: 0,
    bar: 'general',
  });
  expect(await reserve('last', 30)).toMatchObject({ reserved: true });
  expect((await read()).weekly.reserved.general).toBe(5);
});

test('review: legacy release adds no read and zero amount performs no writes', async () => {
  await methods.reserveBalance({ user, reservationId: 'legacy', amount: 0, expiresAt: new Date() });
  const spy = jest.spyOn(mongoose.models.Balance, 'findOne');
  const write = jest.spyOn(mongoose.models.Balance, 'bulkWrite');
  await methods.releaseBalanceReservation({ user, reservationId: 'legacy', amount: 0 });
  expect(spy).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  await methods.releaseBalanceReservation({ user, reservationId: 'legacy', amount: 4 });
  expect(spy).not.toHaveBeenCalled();
  spy.mockRestore();
  write.mockRestore();
});

test('review: auxiliary premium usage is classified independently of its general reservation', async () => {
  await reserve('main', 20);
  await methods.updateBalance({
    user,
    incrementValue: -12,
    weekly: {
      policy,
      model: 'claude-opus-4.6',
      reservationId: 'main',
    },
  });
  expect((await read()).weekly.used).toEqual({ general: 0, premium: 12 });
});

test('review: unrelated writes cannot exhaust settlement retries', async () => {
  await reserve('main', 1);
  const Balance = mongoose.models.Balance;
  const original = Balance.findOneAndUpdate.bind(Balance);
  let interference = 0;
  const spy = jest
    .spyOn(Balance, 'findOneAndUpdate')
    .mockImplementation((filter, update, options) => {
      const query = original(filter, update, options);
      query.pre(async () => {
        if (interference++ < 25) {
          await Promise.all(
            Array.from({ length: 25 }, () =>
              Balance.updateOne({ user }, { $inc: { tokenCredits: 1 } }),
            ),
          );
        }
      });
      return query;
    });
  try {
    await expect(
      methods.updateBalance({ user, incrementValue: -10, weekly: { policy } }),
    ).resolves.toBeDefined();
    expect((await read()).weekly.used.general).toBe(10);
    expect((await read()).tokenCredits).toBe(25);
  } finally {
    spy.mockRestore();
  }
});

test('review: exhausted narrow guards leave the whole operation unapplied with a stable code', async () => {
  await reserve('main', 20);
  const before = await read();
  const original = mongoose.models.Balance.findOneAndUpdate.bind(mongoose.models.Balance);
  const spy = jest
    .spyOn(mongoose.models.Balance, 'findOneAndUpdate')
    .mockImplementation((_filter, update, options) =>
      original({ _id: new mongoose.Types.ObjectId() }, update, options),
    );
  try {
    await expect(
      methods.updateBalance({
        user,
        incrementValue: -15,
        weekly: { policy, reservationId: 'main' },
      }),
    ).rejects.toMatchObject({ code: 'WEEKLY_SETTLEMENT_CONFLICT' });
  } finally {
    spy.mockRestore();
  }
  expect((await read()).weekly).toEqual(before.weekly);
  expect((await read()).reservations).toEqual(before.reservations);
});

test('review: reset without consumption initializes the current window', async () => {
  expect(
    await methods.resetWindow({
      user,
      bar: 'general',
      reason: 'approved',
      actor: 'admin',
      operationId: 'empty',
    }),
  ).toMatchObject({ ok: true });
});

test('review: reset operation ID cannot be reused with another reason', async () => {
  await reserve('main');
  const request = {
    user,
    bar: 'general' as const,
    reason: 'one',
    actor: 'admin',
    operationId: 'conflict',
  };
  await methods.updateBalance({ user, incrementValue: -1, weekly: { policy } });
  await methods.resetWindow(request);
  expect(await methods.resetWindow({ ...request, reason: 'two' })).toMatchObject({
    ok: false,
    error: { code: 'OPERATION_CONFLICT' },
  });
});

test('review: rollover keeps admission available when reset ledger repair fails', async () => {
  await reserve('old');
  const previous = new Date((await read()).weekly.windowStart.getTime() - 7 * 86400000);
  await mongoose.models.Balance.updateOne(
    { user },
    {
      $set: {
        'weekly.windowStart': previous,
        'weekly.resets': [
          {
            at: previous,
            windowStart: previous,
            actor: 'admin',
            reason: 'repair',
            bar: 'general',
            operationId: 'repair',
            transactionId: new mongoose.Types.ObjectId(),
          },
        ],
      },
    },
  );
  const spy = jest
    .spyOn(mongoose.models.Transaction, 'updateOne')
    .mockRejectedValue(new Error('unavailable'));
  try {
    await expect(reserve('new')).resolves.toMatchObject({ reserved: true });
  } finally {
    spy.mockRestore();
  }
});

test('review: reset ledger repair retains the original event timestamp', async () => {
  await reserve('old');
  const at = new Date('2026-01-01T12:00:00Z');
  const transactionId = new mongoose.Types.ObjectId();
  await mongoose.models.Balance.updateOne(
    { user },
    {
      $set: {
        'weekly.windowStart': at,
        'weekly.resets': [
          {
            at,
            windowStart: at,
            actor: 'admin',
            reason: 'timestamp',
            bar: 'general',
            operationId: 'timestamp',
            transactionId,
          },
        ],
      },
    },
  );
  await reserve('new');
  const tx = await mongoose.models.Transaction.findById(transactionId).lean<{ createdAt: Date }>();
  expect(tx?.createdAt).toEqual(at);
});

test('two concurrent settlements cannot spend the same extra credit twice', async () => {
  await reserve('main', 1);
  await mongoose.models.Balance.updateOne(
    { user },
    { tokenCredits: 10, 'weekly.used.general': 100 },
  );
  const otherWorker = createTransactionMethods(mongoose, pricing);
  await Promise.all(
    [methods, otherWorker].map((worker) =>
      worker.updateBalance({ user, incrementValue: -10, weekly: { policy } }),
    ),
  );
  expect((await read()).tokenCredits).toBe(0);
  expect((await read()).weekly.used.general).toBe(110);
});

test('concurrent repeated release removes only its own weekly reservation', async () => {
  await reserve('one', 20);
  await reserve('two', 30);
  await Promise.all(
    [1, 2].map(() =>
      methods.releaseBalanceReservation({ user, reservationId: 'one', amount: 0, bar: 'general' }),
    ),
  );
  expect((await read()).weekly.reserved.general).toBe(30);
  expect((await read()).reservations.map((held) => held.id)).toEqual(['two']);
});

test('reset returns a distinct missing-user code', async () => {
  expect(
    await methods.resetWindow({
      user: new mongoose.Types.ObjectId().toString(),
      bar: 'both',
      reason: 'missing',
      actor: 'admin',
      operationId: 'missing',
    }),
  ).toMatchObject({ ok: false, error: { code: 'USER_NOT_FOUND' } });
});

test('review: explicit repair replays a missing reset ledger exactly once', async () => {
  await reserve('old');
  const at = new Date('2026-01-01T12:00:00Z');
  const transactionId = new mongoose.Types.ObjectId();
  await mongoose.models.Balance.updateOne(
    { user },
    {
      $set: {
        pendingWeeklyResets: [
          {
            at,
            windowStart: at,
            actor: 'admin',
            reason: 'repair',
            bar: 'general',
            operationId: 'pending',
            transactionId,
          },
        ],
      },
    },
  );
  expect(await methods.repairWeeklyResetTransactions({ user })).toMatchObject({ failed: 0 });
  expect(await methods.repairWeeklyResetTransactions({ user })).toMatchObject({ failed: 0 });
  expect(await mongoose.models.Transaction.countDocuments({ _id: transactionId })).toBe(1);
  expect(
    (
      await mongoose.models.Balance.findOne({ user })
        .select('+pendingWeeklyResets')
        .lean<IBalance>()
    )?.pendingWeeklyResets,
  ).toHaveLength(0);
});

test('reset receipts distinguish no-op replay and preserve configured allowances', async () => {
  const resetter = createTransactionMethods(mongoose, pricing, {
    resolvePolicy: async () => ({ ...policy, maxResetsPerWeek: 2 }),
  });
  const request = {
    user,
    bar: 'general' as const,
    actor: 'admin',
    reason: 'approved',
    operationId: 'noop',
  };
  expect(await resetter.resetWindow(request)).toMatchObject({ ok: true });
  expect(await resetter.resetWindow({ ...request, bar: 'both' })).toMatchObject({
    ok: false,
    error: { code: 'OPERATION_CONFLICT' },
  });
  for (const operationId of ['one', 'two']) {
    await resetter.updateBalance({ user, incrementValue: -1, weekly: { policy } });
    expect(await resetter.resetWindow({ ...request, operationId })).toMatchObject({ ok: true });
  }
  await resetter.updateBalance({ user, incrementValue: -1, weekly: { policy } });
  expect(await resetter.resetWindow({ ...request, operationId: 'three' })).toMatchObject({
    ok: false,
    error: { code: 'RESET_LIMIT_REACHED' },
  });
});

test('a multi-model settlement applies both bars in one guarded operation', async () => {
  await reserve('main', 20);
  await methods.updateBalance({
    user,
    incrementValue: -30,
    weeklyCharges: [
      { amount: 10, weekly: { policy, model: 'gpt-5.4-mini', reservationId: 'main' } },
      { amount: 20, weekly: { policy, model: 'claude-opus-4.6', reservationId: 'main' } },
    ],
  });
  expect((await read()).weekly.used).toEqual({ general: 10, premium: 20 });
  expect((await read()).tokenCredits).toBe(0);
});

test('an exhausted multi-model settlement leaves neither bar partially charged', async () => {
  await reserve('main', 20);
  const before = await read();
  const original = mongoose.models.Balance.findOneAndUpdate.bind(mongoose.models.Balance);
  const spy = jest
    .spyOn(mongoose.models.Balance, 'findOneAndUpdate')
    .mockImplementation((_filter, update, options) =>
      original({ _id: new mongoose.Types.ObjectId() }, update, options),
    );
  try {
    await expect(
      methods.updateBalance({
        user,
        incrementValue: -30,
        weeklyCharges: [
          { amount: 10, weekly: { policy, model: 'gpt-5.4-mini', reservationId: 'main' } },
          { amount: 20, weekly: { policy, model: 'claude-opus-4.6', reservationId: 'main' } },
        ],
      }),
    ).rejects.toMatchObject({ code: 'WEEKLY_SETTLEMENT_CONFLICT' });
  } finally {
    spy.mockRestore();
  }
  expect((await read()).weekly).toEqual(before.weekly);
  expect((await read()).reservations).toEqual(before.reservations);
  expect((await read()).tokenCredits).toBe(before.tokenCredits);
});

test('final review: weekly-only admission tolerates an existing extra-credit hold', async () => {
  await mongoose.models.Balance.updateOne({ user }, { reservedCredits: 5 });
  expect(await reserve('weekly-only', 25)).toMatchObject({ reserved: true });
  const stored = await read();
  expect(stored.tokenCredits).toBe(0);
  expect(stored.reservedCredits).toBe(5);
  expect(stored.weekly.reserved.general).toBe(25);
});

test('final review: legacy NaN release performs no database work', async () => {
  const readSpy = jest.spyOn(mongoose.models.Balance, 'findOne');
  const writeSpy = jest.spyOn(mongoose.models.Balance, 'bulkWrite');
  try {
    await expect(
      methods.releaseBalanceReservation({ user, reservationId: 'invalid', amount: NaN }),
    ).resolves.toBeUndefined();
    expect(readSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
  } finally {
    readSpy.mockRestore();
    writeSpy.mockRestore();
  }
});
