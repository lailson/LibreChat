import { allowanceWindow, classifyAllowance, resolveAllowancePolicy } from './allowance';
import { allowanceBalanceSchema, balanceSchema } from './config';
import { cronWindow, weekWindow } from './weekly';

const FORTALEZA = 'America/Fortaleza';

const models = [
  { endpoint: 'openAI', model: 'gpt-6-luna' },
  { endpoint: 'Deepseek', model: 'deepseek-flash' },
  { endpoint: 'Ollama', model: 'llama-local' },
];

const enabled = {
  enabled: true,
  limit: 10_000_000,
  window: { unit: 'month', day: 1, hour: 0, tz: FORTALEZA },
  models,
};

describe('allowanceWindow', () => {
  test.each([
    [
      'last second of December closes the year',
      '2027-01-01T02:59:59Z',
      '2026-12-01T03:00:00Z',
      '2027-01-01T03:00:00Z',
    ],
    [
      'midnight of January 1 opens the new year',
      '2027-01-01T03:00:00Z',
      '2027-01-01T03:00:00Z',
      '2027-02-01T03:00:00Z',
    ],
    [
      'last second of February (common year)',
      '2027-03-01T02:59:59Z',
      '2027-02-01T03:00:00Z',
      '2027-03-01T03:00:00Z',
    ],
    [
      'midnight of March 1 after February',
      '2027-03-01T03:00:00Z',
      '2027-03-01T03:00:00Z',
      '2027-04-01T03:00:00Z',
    ],
    [
      'February 29 of a leap year',
      '2028-02-29T23:00:00Z',
      '2028-02-01T03:00:00Z',
      '2028-03-01T03:00:00Z',
    ],
    [
      'last second of a 31-day month',
      '2026-12-01T02:59:59Z',
      '2026-11-01T03:00:00Z',
      '2026-12-01T03:00:00Z',
    ],
    ['mid-month', '2026-12-15T12:00:00Z', '2026-12-01T03:00:00Z', '2027-01-01T03:00:00Z'],
  ])('%s', (_label, now, start, resets) => {
    expect(allowanceWindow(new Date(now), FORTALEZA, 1, 0)).toEqual({
      windowStart: new Date(start),
      resetsAt: new Date(resets),
    });
  });

  test('uses the configured day and local hour', () => {
    expect(allowanceWindow(new Date('2027-02-15T12:00:00Z'), FORTALEZA, 15, 6)).toEqual({
      windowStart: new Date('2027-02-15T09:00:00Z'),
      resetsAt: new Date('2027-03-15T09:00:00Z'),
    });
    expect(allowanceWindow(new Date('2027-02-15T08:59:59Z'), FORTALEZA, 15, 6).windowStart).toEqual(
      new Date('2027-01-15T09:00:00Z'),
    );
  });

  test('keeps the local hour across a DST change', () => {
    expect(allowanceWindow(new Date('2027-04-10T12:00:00Z'), 'America/New_York', 1, 0)).toEqual({
      windowStart: new Date('2027-04-01T04:00:00Z'),
      resetsAt: new Date('2027-05-01T04:00:00Z'),
    });
    expect(allowanceWindow(new Date('2027-03-10T12:00:00Z'), 'America/New_York', 1, 0)).toEqual({
      windowStart: new Date('2027-03-01T05:00:00Z'),
      resetsAt: new Date('2027-04-01T04:00:00Z'),
    });
  });

  test('does not share the memoized calendar with the weekly window', () => {
    const now = new Date('2027-02-10T12:00:00Z');
    const weekly = weekWindow(now, FORTALEZA, 1, 0);
    const monthly = allowanceWindow(now, FORTALEZA, 1, 0);
    expect(monthly.windowStart).toEqual(new Date('2027-02-01T03:00:00Z'));
    expect(weekly.windowStart).not.toEqual(monthly.windowStart);
  });

  test.each([
    [0, 0],
    [29, 0],
    [1.5, 0],
    [1, 24],
    [1, -1],
  ])('rejects day %p hour %p', (day, hour) => {
    expect(() => allowanceWindow(new Date(), FORTALEZA, day, hour)).toThrow(RangeError);
  });

  test('rejects an invalid instant', () => {
    expect(() => allowanceWindow(new Date(Number.NaN), FORTALEZA, 1, 0)).toThrow(RangeError);
  });
});

describe('classifyAllowance', () => {
  test('matches the exact (endpoint, billed model) pair', () => {
    expect(classifyAllowance('openAI', 'gpt-6-luna', models)).toBe(true);
    expect(classifyAllowance('Deepseek', 'deepseek-flash', models)).toBe(true);
  });

  test('the same suffix on another endpoint does not match', () => {
    expect(classifyAllowance('OpenRouter', 'deepseek-flash', models)).toBe(false);
    expect(classifyAllowance('requesty-extras', 'gpt-6-luna', models)).toBe(false);
    expect(classifyAllowance('openAI', 'azure/gpt-6-luna', models)).toBe(false);
    expect(classifyAllowance('openAI', 'GPT-6-LUNA', models)).toBe(false);
    expect(classifyAllowance('openAI', 'gpt-6-luna-pro', models)).toBe(false);
  });

  test('resolves the endpoint alias before comparing', () => {
    expect(classifyAllowance('ollama', 'llama-local', models)).toBe(true);
    expect(classifyAllowance('OLLAMA', 'llama-local', models)).toBe(true);
  });

  test('a missing endpoint or model never matches', () => {
    expect(classifyAllowance(undefined, 'gpt-6-luna', models)).toBe(false);
    expect(classifyAllowance('openAI', undefined, models)).toBe(false);
    expect(classifyAllowance('openAI', 'gpt-6-luna', [])).toBe(false);
  });
});

describe('balance.allowance schema', () => {
  test('parses the policy with defaults', () => {
    const parsed = allowanceBalanceSchema.parse(enabled);
    expect(parsed).toEqual({
      ...enabled,
      maxOutputTokens: 32000,
      groups: {},
      onExhausted: 'block',
    });
  });

  test('absent policy keeps balance parsing unchanged', () => {
    const parsed = balanceSchema.parse({ enabled: true });
    expect(parsed).not.toHaveProperty('allowance');
  });

  test.each([
    ['top level', { ...enabled, limt: 5 }],
    ['window', { ...enabled, window: { ...enabled.window, weekday: 1 } }],
    ['models entry', { ...enabled, models: [{ ...models[0], suffix: true }] }],
    ['group', { ...enabled, groups: { vip: { limit: 1, extra: 2 } } }],
  ])('an unknown key in %s is an error', (_where, input) => {
    expect(allowanceBalanceSchema.safeParse(input).success).toBe(false);
    expect(balanceSchema.safeParse({ allowance: input }).success).toBe(false);
  });

  test.each([
    ['limit missing', { ...enabled, limit: undefined }],
    ['no models', { ...enabled, models: [] }],
    ['duplicate pair', { ...enabled, models: [models[0], { ...models[0] }] }],
    ['day past 28', { ...enabled, window: { ...enabled.window, day: 29 } }],
    ['unit other than month', { ...enabled, window: { ...enabled.window, unit: 'week' } }],
    ['invalid timezone', { ...enabled, window: { ...enabled.window, tz: 'Mars/Olympus' } }],
    ['negative limit', { ...enabled, limit: -1 }],
    ['fractional limit', { ...enabled, limit: 1.5 }],
    ['fallback not available', { ...enabled, onExhausted: 'fallback' }],
  ])('rejects an enabled policy with %s', (_label, input) => {
    expect(allowanceBalanceSchema.safeParse(input).success).toBe(false);
  });

  test('a disabled policy needs no limit or models', () => {
    expect(allowanceBalanceSchema.parse({ enabled: false })).toMatchObject({ enabled: false });
  });
});

describe('resolveAllowancePolicy', () => {
  test('is undefined unless enabled', () => {
    expect(resolveAllowancePolicy(undefined)).toBeUndefined();
    expect(resolveAllowancePolicy({ enabled: false } as never)).toBeUndefined();
  });

  test('fills defaults once and memoizes', () => {
    const input = { ...enabled } as never;
    const first = resolveAllowancePolicy(input);
    expect(first?.maxOutputTokens).toBe(32000);
    expect(resolveAllowancePolicy(input)).toBe(first);
  });
});

describe('cronWindow serves day, week and month windows on one engine', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;

  test.each([
    [
      'day',
      '0 0 * * *',
      2 * DAY_MS,
      3,
      '2027-01-01T02:59:59Z',
      '2026-12-31T03:00:00Z',
      '2027-01-01T03:00:00Z',
    ],
    [
      'day',
      '0 0 * * *',
      2 * DAY_MS,
      3,
      '2027-01-01T03:00:00Z',
      '2027-01-01T03:00:00Z',
      '2027-01-02T03:00:00Z',
    ],
    [
      'week',
      '0 0 * * 6',
      8 * DAY_MS,
      3,
      '2027-01-02T03:00:00Z',
      '2027-01-02T03:00:00Z',
      '2027-01-09T03:00:00Z',
    ],
    [
      'month',
      '0 0 1 * *',
      35 * DAY_MS,
      4,
      '2027-03-01T02:59:59Z',
      '2027-02-01T03:00:00Z',
      '2027-03-01T03:00:00Z',
    ],
  ])('%s %s at %s', (_unit, pattern, lookback, runs, now, start, resets) => {
    expect(cronWindow(new Date(now), pattern, FORTALEZA, lookback, runs)).toEqual({
      windowStart: new Date(start),
      resetsAt: new Date(resets),
    });
  });
});
