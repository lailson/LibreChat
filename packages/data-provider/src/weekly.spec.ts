import type { z } from 'zod';
import { balanceSchema, configSchema, weeklyBalanceSchema } from './config';
import { resolveWeeklyPolicy } from './weekly';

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
    { repairIntervalMinutes: -1 },
    { repairIntervalMinutes: 1.5 },
  ])('rejects invalid weekly values %j', (invalid) => {
    expect(
      balanceSchema.safeParse({ weekly: { general: 100, premium: 50, ...invalid } }).success,
    ).toBe(false);
  });
});

test.each([{}, { enabled: false }])(
  'accepts disabled weekly configuration without limits: %j',
  (weekly) => {
    expect(configSchema.strict().safeParse({ version: '1.2.8', balance: { weekly } }).success).toBe(
      true,
    );
  },
);
test.each([{ enabled: true }, { enabled: true, general: 100 }, { enabled: true, premium: 50 }])(
  'requires both limits only when enabled: %j',
  (weekly) => {
    expect(configSchema.strict().safeParse({ version: '1.2.8', balance: { weekly } }).success).toBe(
      false,
    );
  },
);

test('types disabled policy without forcing limit values', () => {
  const disabled: z.input<typeof weeklyBalanceSchema> = { enabled: false };
  expect(weeklyBalanceSchema.parse(disabled).enabled).toBe(false);
});

test('review: runtime policy uses schema defaults and preserves configured groups', () => {
  const input = {
    enabled: true,
    general: 100,
    premium: 50,
    groups: { team: { general: 200, premium: 100 } },
  };
  expect(resolveWeeklyPolicy(input)).toEqual(weeklyBalanceSchema.parse(input));
});

test('final review: resolves each configuration identity only once', () => {
  const input = { enabled: true, general: 100, premium: 50 };
  const parse = jest.spyOn(weeklyBalanceSchema, 'parse');
  const first = resolveWeeklyPolicy(input);
  expect(resolveWeeklyPolicy(input)).toBe(first);
  expect(parse).toHaveBeenCalledTimes(1);
  expect(resolveWeeklyPolicy({ ...input })).not.toBe(first);
  expect(parse).toHaveBeenCalledTimes(2);
});

test('accepts the reset-ledger repair interval, including 0 to turn it off', () => {
  for (const repairIntervalMinutes of [0, 5]) {
    expect(
      balanceSchema.parse({ weekly: { general: 1, premium: 1, repairIntervalMinutes } }).weekly
        ?.repairIntervalMinutes,
    ).toBe(repairIntervalMinutes);
  }
});
