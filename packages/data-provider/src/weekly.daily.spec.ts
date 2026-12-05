import { cronWindow, dayWindow, weekWindow, weeklyBarUnit, weeklyBarWindow } from './weekly';
import { weeklyBalanceSchema } from './config';

const FORTALEZA = 'America/Fortaleza';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const weekOnly = weeklyBalanceSchema.parse({
  enabled: true,
  general: 4_000_000,
  premium: 2_000_000,
});
const dailyGeneral = weeklyBalanceSchema.parse({
  enabled: true,
  general: 2_000_000,
  premium: 2_000_000,
  windows: { general: 'day' },
});

describe('dayWindow', () => {
  test.each([
    [
      '23:59:59 local stays in the day',
      '2026-12-10T02:59:59Z',
      '2026-12-09T03:00:00Z',
      '2026-12-10T03:00:00Z',
    ],
    [
      '00:00 local opens the next day',
      '2026-12-10T03:00:00Z',
      '2026-12-10T03:00:00Z',
      '2026-12-11T03:00:00Z',
    ],
    ['mid-day', '2026-12-10T15:00:00Z', '2026-12-10T03:00:00Z', '2026-12-11T03:00:00Z'],
    [
      'turn of the week (Saturday 00:00)',
      '2026-12-12T03:00:00Z',
      '2026-12-12T03:00:00Z',
      '2026-12-13T03:00:00Z',
    ],
    [
      'last second of the month',
      '2027-01-01T02:59:59Z',
      '2026-12-31T03:00:00Z',
      '2027-01-01T03:00:00Z',
    ],
    [
      'turn of the month and year',
      '2027-01-01T03:00:00Z',
      '2027-01-01T03:00:00Z',
      '2027-01-02T03:00:00Z',
    ],
    [
      'February 28 into March 1',
      '2027-03-01T02:59:59Z',
      '2027-02-28T03:00:00Z',
      '2027-03-01T03:00:00Z',
    ],
  ])('%s', (_label, now, start, resets) => {
    expect(dayWindow(new Date(now), FORTALEZA, 0)).toEqual({
      windowStart: new Date(start),
      resetsAt: new Date(resets),
    });
  });

  test('keeps local midnight across DST (23 h and 25 h days)', () => {
    expect(dayWindow(new Date('2027-03-14T12:00:00Z'), 'America/New_York', 0)).toEqual({
      windowStart: new Date('2027-03-14T05:00:00Z'),
      resetsAt: new Date('2027-03-15T04:00:00Z'),
    });
    expect(dayWindow(new Date('2027-11-07T12:00:00Z'), 'America/New_York', 0)).toEqual({
      windowStart: new Date('2027-11-07T04:00:00Z'),
      resetsAt: new Date('2027-11-08T05:00:00Z'),
    });
  });

  test('the last hour of a 25-hour day reaches back more than a day to its start', () => {
    /** 2028-11-05 is a 25-hour day in New York; 23:30 local is 24.5 h after its 00:00. */
    expect(dayWindow(new Date('2028-11-06T04:30:00Z'), 'America/New_York', 0)).toEqual({
      windowStart: new Date('2028-11-05T04:00:00Z'),
      resetsAt: new Date('2028-11-06T05:00:00Z'),
    });
  });

  test.each([[24], [-1], [1.5]])('rejects hour %p', (hour) => {
    expect(() => dayWindow(new Date(), FORTALEZA, hour)).toThrow(RangeError);
  });

  test('a cold call resolves the same as a warm one', () => {
    const now = new Date('2031-05-06T12:00:00Z');
    const cold = dayWindow(now, 'Asia/Kathmandu', 5);
    expect(dayWindow(new Date(now.getTime() + HOUR_MS), 'Asia/Kathmandu', 5)).toEqual(cold);
    expect(cold.windowStart).toEqual(new Date('2031-05-05T23:15:00Z'));
  });
});

describe('weeklyBarWindow', () => {
  test('without windows both bars keep the weekly window, instant by instant', () => {
    const zones = [FORTALEZA, 'UTC', 'America/New_York'];
    const start = new Date('2026-11-01T00:00:00Z').getTime();
    let compared = 0;
    for (const tz of zones) {
      const policy = { ...weekOnly, reset: { ...weekOnly.reset, tz } };
      for (let t = start; t < start + 21 * DAY_MS; t += 37 * 60 * 1000) {
        const now = new Date(t);
        const week = weekWindow(now, tz, policy.reset.weekday, policy.reset.hour);
        expect(weeklyBarWindow(policy, 'general', now)).toEqual(week);
        expect(weeklyBarWindow(policy, 'premium', now)).toEqual(week);
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(2000);
  });

  test('a daily General turns at local midnight and does not accumulate days', () => {
    expect(weeklyBarWindow(dailyGeneral, 'general', new Date('2026-12-10T02:59:59Z'))).toEqual({
      windowStart: new Date('2026-12-09T03:00:00Z'),
      resetsAt: new Date('2026-12-10T03:00:00Z'),
    });
    expect(weeklyBarWindow(dailyGeneral, 'general', new Date('2026-12-10T03:00:00Z'))).toEqual({
      windowStart: new Date('2026-12-10T03:00:00Z'),
      resetsAt: new Date('2026-12-11T03:00:00Z'),
    });
  });

  test('Premium stays weekly (Saturday 00:00) when only General is daily', () => {
    for (const now of ['2026-12-10T02:59:59Z', '2026-12-10T03:00:00Z', '2026-12-11T20:00:00Z']) {
      expect(weeklyBarWindow(dailyGeneral, 'premium', new Date(now))).toEqual({
        windowStart: new Date('2026-12-05T03:00:00Z'),
        resetsAt: new Date('2026-12-12T03:00:00Z'),
      });
    }
    expect(weeklyBarUnit(dailyGeneral, 'premium')).toBe('week');
    expect(weeklyBarUnit(dailyGeneral, 'general')).toBe('day');
    expect(weeklyBarUnit(weekOnly, 'general')).toBe('week');
  });
});

describe('weekly.windows config', () => {
  test('a weekly-only config parses exactly as before (no new keys)', () => {
    expect(weekOnly).not.toHaveProperty('windows');
    expect(Object.keys(weekOnly).sort()).toEqual(
      [
        'enabled',
        'general',
        'groups',
        'maxResetsPerWeek',
        'premium',
        'premiumModels',
        'reset',
      ].sort(),
    );
  });

  test.each([
    ['unknown bar', { windows: { general: 'day', extra: 'day' } }],
    ['unknown unit', { windows: { general: 'month' } }],
  ])('rejects %s', (_label, input) => {
    expect(
      weeklyBalanceSchema.safeParse({ enabled: true, general: 1, premium: 1, ...input }).success,
    ).toBe(false);
  });
});

describe('cronWindow cache key', () => {
  test('a warm window in one zone never answers for another zone', () => {
    const now = new Date('2032-02-04T12:00:00Z');
    const utc = cronWindow(now, '0 0 * * 6', 'UTC', 8 * DAY_MS, 3);
    const fortaleza = cronWindow(now, '0 0 * * 6', FORTALEZA, 8 * DAY_MS, 3);
    expect(utc.windowStart).toEqual(new Date('2032-01-31T00:00:00Z'));
    expect(fortaleza.windowStart).toEqual(new Date('2032-01-31T03:00:00Z'));
  });

  test('a warm window never hides a lookback too short to resolve cold', () => {
    const now = new Date('2032-03-10T12:00:00Z');
    cronWindow(now, '0 0 * * 3', 'UTC', 8 * DAY_MS, 3);
    expect(() => cronWindow(now, '0 0 * * 3', 'UTC', HOUR_MS, 3)).toThrow(RangeError);
  });
});
