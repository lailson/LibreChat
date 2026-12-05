import { weekWindow, weeklyBalanceSchema } from 'librechat-data-provider';
import type { WeeklyBar } from 'librechat-data-provider';
import type { AdmissionRecord } from './admission';
import type { IBalanceReservation } from '~/types';
import * as base from './__fixtures__/admissionBase';
import * as head from './admission';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Deterministic PRNG so a failure reproduces from its seed. */
function prng(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    return state / 2 ** 31;
  };
}

const policies = [
  weeklyBalanceSchema.parse({ enabled: true, general: 4_000_000, premium: 2_000_000 }),
  weeklyBalanceSchema.parse({
    enabled: true,
    general: 100,
    premium: 0,
    reset: { weekday: 1, hour: 5, tz: 'America/New_York' },
  }),
  weeklyBalanceSchema.parse({
    enabled: true,
    general: 1000,
    premium: 400,
    reset: { weekday: 6, hour: 0, tz: 'UTC' },
  }),
];

describe('weekly-only config: head admission equals the base (origin/main) instant by instant', () => {
  test.each(policies.map((policy, i) => [i, policy]))('policy %i', (_i, policy) => {
    const random = prng(665 + Number(_i));
    const origin = new Date('2026-10-01T00:00:00Z').getTime();
    let compared = 0;
    for (let n = 0; n < 1500; n++) {
      const now = new Date(origin + Math.floor(random() * 120 * DAY_MS));
      const { tz, weekday, hour } = policy.reset;
      const current = weekWindow(now, tz, weekday, hour).windowStart;
      /** The record's week: current, the previous one, or absent. */
      const pick = random();
      const previous = new Date(current.getTime() - 7 * DAY_MS);
      let recordWeek: Date | undefined;
      if (pick < 0.6) {
        recordWeek = current;
      } else if (pick < 0.9) {
        recordWeek = previous;
      }
      const amount = (cap: number) => Math.floor(random() * cap);
      const record: AdmissionRecord = {
        autoRefillEnabled: false,
        refillIntervalValue: 30,
        refillIntervalUnit: 'days',
        refillAmount: 0,
        lastRefill: new Date(origin),
        tokenCredits: amount(5000),
        reservedCredits: amount(500),
        weeklyLimit: random() < 0.3 ? { general: amount(3000), premium: amount(800) } : undefined,
        weekly: recordWeek
          ? {
              windowStart: recordWeek,
              used: { general: amount(5_000_000), premium: amount(2_500_000) },
              reserved: { general: amount(1000), premium: amount(1000) },
              resets: [],
            }
          : undefined,
      };
      const reservations = Array.from({ length: amount(4) }, (_, k) => ({
        id: String(k),
        amount: 0,
        expiresAt: new Date(now.getTime() + (random() < 0.8 ? 60000 : -60000)),
        weekly: {
          bar: (random() < 0.5 ? 'general' : 'premium') as WeeklyBar,
          windowStart: random() < 0.7 ? current : previous,
          amount: amount(500),
        },
      })) as IBalanceReservation[];
      for (const bar of ['general', 'premium'] as const) {
        const request = { weekly: policy, bar, amount: amount(3000), now };
        expect(head.balanceAdmission(record, request)).toEqual(
          base.balanceAdmission(record, request),
        );
      }
      expect(head.weeklyUsageView(record, policy, now)).toEqual(
        base.weeklyUsageView(record, policy, now),
      );
      if (record.weekly) {
        expect(head.weeklyReservationTotals(reservations, record.weekly, now)).toEqual(
          base.weeklyReservationTotals(reservations, record.weekly.windowStart, now),
        );
      }
      compared++;
    }
    expect(compared).toBe(1500);
  });
});
