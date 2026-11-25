import { Cron } from 'croner';
import { classifyWeeklyModel, weekWindowStart, weekWindow } from './weekly';

test('memoizes the calendar until the next boundary without exposing mutable cached dates', () => {
  const runs = jest.spyOn(Cron.prototype, 'nextRuns');
  const first = weekWindow(new Date('2031-02-04T12:00:00Z'), 'UTC', 2, 7);
  first.windowStart.setFullYear(2000);
  expect(
    weekWindow(new Date('2031-02-04T13:00:00Z'), 'UTC', 2, 7).windowStart.getUTCFullYear(),
  ).toBe(2031);
  expect(runs).toHaveBeenCalledTimes(1);
  weekWindow(new Date('2031-02-11T07:00:00Z'), 'UTC', 2, 7);
  expect(runs).toHaveBeenCalledTimes(2);
});

describe('weekly foundations', () => {
  test.each([
    ['2026-11-21T02:59:59Z', '2026-11-14T03:00:00Z'],
    ['2026-11-21T03:00:00Z', '2026-11-21T03:00:00Z'],
    ['2027-01-01T12:00:00Z', '2026-12-26T03:00:00Z'],
    ['2027-01-02T03:00:00Z', '2027-01-02T03:00:00Z'],
  ])('aligns %s to Fortaleza Saturday', (now, expected) => {
    expect(weekWindowStart(new Date(now), 'America/Fortaleza', 6, 0)).toEqual(new Date(expected));
  });

  test('uses the configured timezone and local hour across DST', () => {
    expect(weekWindowStart(new Date('2026-03-09T12:00:00Z'), 'America/New_York', 0, 0)).toEqual(
      new Date('2026-03-08T05:00:00Z'),
    );
  });

  test.each([
    ['2026-03-08T06:59:59Z', '2026-03-01T07:00:00Z'],
    ['2026-03-08T07:00:00Z', '2026-03-08T07:00:00Z'],
  ])('shifts a DST gap to the first valid hour: %s', (now, expected) => {
    expect(weekWindowStart(new Date(now), 'America/New_York', 0, 2)).toEqual(new Date(expected));
  });
  test.each(['2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z'])(
    'uses the first occurrence of an ambiguous hour: %s',
    (now) => {
      expect(weekWindowStart(new Date(now), 'America/New_York', 0, 1)).toEqual(
        new Date('2026-11-01T05:00:00Z'),
      );
    },
  );
  test('rejects invalid dates and calendar parameters', () => {
    expect(() => weekWindowStart(new Date('invalid'), 'UTC', 6, 0)).toThrow();
    expect(() => weekWindowStart(new Date(), 'UTC', 7, 0)).toThrow();
    expect(() => weekWindowStart(new Date(), 'UTC', 6, 24)).toThrow();
    expect(() => weekWindowStart(new Date(), 'invalid/zone', 6, 0)).toThrow();
  });

  test('classifies the exact billing model; unknown models are general', () => {
    expect(classifyWeeklyModel('expensive', ['expensive'])).toBe('premium');
    expect(classifyWeeklyModel('or-auto', ['expensive'])).toBe('general');
    expect(classifyWeeklyModel('Expensive', ['expensive'])).toBe('premium');
    expect(classifyWeeklyModel(undefined, ['expensive'])).toBe('general');
  });
});

test.each([
  ['2026-11-21T02:59:59Z', '2026-11-14T03:00:00Z', '2026-11-21T03:00:00Z'],
  ['2026-11-21T03:00:00Z', '2026-11-21T03:00:00Z', '2026-11-28T03:00:00Z'],
])('returns the next reset strictly after %s', (now, start, end) => {
  expect(weekWindow(new Date(now), 'America/Fortaleza', 6, 0)).toEqual({
    windowStart: new Date(start),
    resetsAt: new Date(end),
  });
});
test('keeps next reset aligned to local time across DST', () => {
  expect(weekWindow(new Date('2026-03-08T05:00:00Z'), 'America/New_York', 0, 0)).toEqual({
    windowStart: new Date('2026-03-08T05:00:00Z'),
    resetsAt: new Date('2026-03-15T04:00:00Z'),
  });
});
