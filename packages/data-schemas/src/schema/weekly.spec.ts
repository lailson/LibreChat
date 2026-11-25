import mongoose from 'mongoose';
import balanceSchema from './balance';

const Balance = mongoose.model('WeeklySchemaTest', balanceSchema);

test('stores weekly usage, reset audit and reservation admission window', () => {
  const windowStart = new Date('2026-11-21T03:00:00Z');
  const balance = new Balance({
    user: new mongoose.Types.ObjectId(),
    weeklyLimit: { general: 100, premium: 50 },
    weekly: {
      windowStart,
      used: { general: 30, premium: 10 },
      reserved: { general: 5, premium: 0 },
      resets: [{ at: new Date(), actor: 'admin-id', reason: 'approved', bar: 'both', windowStart }],
    },
    reservations: [
      { id: 'request', amount: 5, expiresAt: new Date(), bar: 'general', windowStart },
    ],
  });
  expect(balance.validateSync()).toBeUndefined();
  expect(balance.toObject().weekly?.windowStart).toEqual(windowStart);
  expect(balance.toObject().weekly?.resets[0]).toMatchObject({
    actor: 'admin-id',
    bar: 'both',
    windowStart,
  });
  expect(balance.toObject().reservations?.[0]).toMatchObject({ bar: 'general', windowStart });
});

test('does not add weekly fields to legacy documents', () => {
  const balance = new Balance({ user: new mongoose.Types.ObjectId() }).toObject();
  expect(balance).not.toHaveProperty('weekly');
  expect(balance).not.toHaveProperty('weeklyLimit');
});
