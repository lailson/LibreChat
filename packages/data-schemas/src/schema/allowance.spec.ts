import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { IBalance, IBalanceReservation } from '../types/balance';
import { allowanceUsage } from '../utils/allowance';
import balanceSchema from './balance';

const Balance: mongoose.Model<IBalance> =
  mongoose.models.Balance || mongoose.model<IBalance>('Balance', balanceSchema);
let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
afterEach(async () => {
  await Balance.deleteMany({});
});

const december = new Date('2026-12-01T03:00:00Z');
const january = new Date('2027-01-01T03:00:00Z');

test('a balance without the field is zero use in any window', async () => {
  const user = new mongoose.Types.ObjectId();
  await Balance.collection.insertOne({ user, tokenCredits: 500 });
  const record = await Balance.findOne({ user }).select('+allowance +reservations').lean();
  expect(record).not.toHaveProperty('allowance');
  expect(allowanceUsage(record, january)).toEqual({ used: 0, reserved: 0 });
  expect(allowanceUsage(null, january)).toEqual({ used: 0, reserved: 0 });
});

test('keeps one entry per open window, so the previous month survives with its pending hold', async () => {
  const user = new mongoose.Types.ObjectId();
  const reservation: IBalanceReservation = {
    id: 'request',
    amount: 0,
    expiresAt: new Date('2027-01-01T03:05:00Z'),
    allowance: { windowStart: december, amount: 40 },
  };
  await Balance.create({
    user,
    allowance: [
      { windowStart: december, used: 900, reserved: 40 },
      { windowStart: january, used: 10, reserved: 0 },
    ],
    reservations: [reservation],
  });
  const record = await Balance.findOne({ user }).select('+allowance +reservations').lean();
  expect(allowanceUsage(record, december)).toEqual({ used: 900, reserved: 40 });
  expect(allowanceUsage(record, january)).toEqual({ used: 10, reserved: 0 });
  expect(allowanceUsage(record, new Date('2027-02-01T03:00:00Z'))).toEqual({
    used: 0,
    reserved: 0,
  });
  expect(record?.reservations?.[0]).toMatchObject({
    allowance: { windowStart: december, amount: 40 },
  });
});

test('the allowance stays out of default reads and does not change existing fields', async () => {
  const user = new mongoose.Types.ObjectId();
  await Balance.create({
    user,
    tokenCredits: 7,
    allowance: [{ windowStart: january, used: 1, reserved: 0 }],
  });
  const record = await Balance.findOne({ user }).lean();
  expect(record).not.toHaveProperty('allowance');
  expect(record?.tokenCredits).toBe(7);
  const fresh = new Balance({ user: new mongoose.Types.ObjectId() });
  expect(fresh.toObject()).not.toHaveProperty('allowance');
});

test('rejects negative counters', () => {
  const balance = new Balance({
    user: new mongoose.Types.ObjectId(),
    allowance: [{ windowStart: january, used: -1, reserved: 0 }],
  });
  expect(balance.validateSync()?.errors).toHaveProperty(['allowance.0.used']);
});
