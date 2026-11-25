import { weeklyBalanceSchema, weekWindow } from 'librechat-data-provider';
import * as admission from './admission';

const policy = weeklyBalanceSchema.parse({ enabled: true, general: 100, premium: 50 });

test('review: public usage view clamps percentages and uses snapshot or config', () => {
  const now = new Date('2026-11-25T12:00:00Z');
  const { windowStart, resetsAt } = weekWindow(now, policy.reset.tz, 6, 0);
  const record = {
    tokenCredits: 0,
    weekly: {
      windowStart,
      used: { general: 150, premium: 10 },
      reserved: { general: 7, premium: 3 },
      resets: [],
    },
    weeklyLimit: { general: 100, premium: 20 },
  };
  expect(admission.weeklyUsageView(record, policy, now)).toEqual({
    general: { used: 150, reserved: 7, limit: 100, pct: 100, resetsAt },
    premium: { used: 10, reserved: 3, limit: 20, pct: 50, resetsAt },
  });
  expect(
    admission.weeklyUsageView(
      {
        ...record,
        weeklyLimit: undefined,
        weekly: { ...record.weekly, windowStart: new Date('2026-11-01') },
      },
      policy,
      now,
    ),
  ).toEqual({
    /** A previous window's holds no longer count, exactly like its usage. */
    general: { used: 0, reserved: 0, limit: 100, pct: 0, resetsAt },
    premium: { used: 0, reserved: 0, limit: 50, pct: 0, resetsAt },
  });
});
