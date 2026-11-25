import { balanceSchema } from './config';

describe('weekly balance configuration', () => {
  test('leaves legacy configuration unchanged without the weekly key', () => {
    expect(balanceSchema.parse({})).not.toHaveProperty('weekly');
    expect(balanceSchema.parse({}).autoRefillEnabled).toBe(false);
  });
  test('defaults to disabled, Saturday in Fortaleza and one admin reset', () => {
    expect(balanceSchema.parse({ weekly: { general: 4000000, premium: 2000000 } }).weekly).toEqual({
      enabled: false,
      general: 4000000,
      premium: 2000000,
      reset: { weekday: 6, hour: 0, tz: 'America/Fortaleza' },
      premiumModels: [],
      groups: {},
      maxResetsPerWeek: 1,
    });
  });
  test.each([
    { general: -1 },
    { premium: Infinity },
    { reset: { weekday: 7 } },
    { reset: { hour: 24 } },
    { reset: { tz: 'invalid/zone' } },
    { maxResetsPerWeek: -1 },
  ])('rejects invalid weekly values %j', (invalid) => {
    expect(
      balanceSchema.safeParse({ weekly: { general: 100, premium: 50, ...invalid } }).success,
    ).toBe(false);
  });
});
