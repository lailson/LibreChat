import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { IBalanceReservation } from '../types/balance';
import { matchModelName, findMatchingPattern } from '../methods/test-helpers';
import { createTransactionMethods } from '../methods/transaction';
import { createTxMethods } from '../methods/tx';
import balanceSchema from './balance';

const Balance = mongoose.model('Balance', balanceSchema);
const methods = createTransactionMethods(
  mongoose,
  createTxMethods(mongoose, { matchModelName, findMatchingPattern }),
);
let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

test('stores weekly usage, reset audit and reservation admission window', () => {
  const windowStart = new Date('2026-11-21T03:00:00Z');
  const reservation: IBalanceReservation = {
    id: 'request',
    amount: 3,
    expiresAt: new Date(),
    weekly: { bar: 'general', windowStart, amount: 5 },
  };
  const balance = new Balance({
    user: new mongoose.Types.ObjectId(),
    weeklyLimit: { general: 100, premium: 50 },
    weekly: {
      windowStart,
      used: { general: 30, premium: 10 },
      reserved: { general: 5, premium: 0 },
      resets: [{ at: new Date(), actor: 'admin-id', reason: 'approved', bar: 'both', windowStart }],
    },
    reservations: [reservation],
  });
  expect(balance.validateSync()).toBeUndefined();
  expect(balance.toObject().weekly?.windowStart).toEqual(windowStart);
  expect(balance.toObject().weekly?.resets[0]).toMatchObject({
    actor: 'admin-id',
    bar: 'both',
    windowStart,
  });
  expect(balance.toObject().reservations?.[0]).toMatchObject({
    amount: 3,
    weekly: { bar: 'general', windowStart, amount: 5 },
  });
});

test.each(['new', 'existing'])(
  'does not add weekly fields through real upsert of a %s document',
  async (state) => {
    const user = new mongoose.Types.ObjectId();
    if (state === 'existing') {
      await Balance.create({ user, tokenCredits: 10 });
    }
    const result = await methods.upsertBalanceFields(user.toString(), { tokenCredits: 20 });
    expect(result).not.toHaveProperty('weekly');
    expect(result).not.toHaveProperty('weeklyLimit');
    const stored = await Balance.collection.findOne({ user });
    expect(stored?.tokenCredits).toBe(20);
    expect(stored).not.toHaveProperty('weekly');
    expect(stored).not.toHaveProperty('weeklyLimit');
  },
);

test('retains legacy reservation amounts independently of weekly reservations', async () => {
  const user = new mongoose.Types.ObjectId();
  const windowStart = new Date('2026-11-21T03:00:00Z');
  await Balance.create({
    user,
    tokenCredits: 100,
    reservations: [
      {
        id: 'request',
        amount: 3,
        expiresAt: new Date(Date.now() + 60000),
        weekly: { bar: 'premium', windowStart, amount: 5 },
      },
    ],
    reservedCredits: 3,
  });
  expect(
    (await methods.findBalanceByUser(user.toString(), { includeReservedCredits: true }))
      ?.reservedCredits,
  ).toBe(3);
  const stored = await Balance.findOne({ user }).select('+reservations').lean();
  expect(stored?.reservations?.[0]).toMatchObject({
    amount: 3,
    weekly: { amount: 5, bar: 'premium', windowStart },
  });
  await methods.releaseBalanceReservation({
    user: user.toString(),
    reservationId: 'request',
    amount: 3,
    bar: 'premium',
  });
  const released = await Balance.findOne({ user }).select('+reservedCredits +reservations').lean();
  expect(released?.reservedCredits).toBe(0);
  expect(released?.tokenCredits).toBe(100);
  expect(released?.reservations).toEqual([]);
});
