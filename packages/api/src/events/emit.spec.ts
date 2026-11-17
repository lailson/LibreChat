import { createHmac } from 'crypto';
import type { ProviderRateLimited, ProviderRequestCost } from './types';
import { createEventEmitter, createConfiguredEventEmitter } from './emit';

const RATE_LIMITED_KEYS = [
  'event',
  'v',
  'ts',
  'provider',
  'model',
  'code',
  'retry_after_s',
  'phase',
  'uid',
];

const REQUEST_COST_KEYS = [
  'event',
  'v',
  'ts',
  'provider',
  'model',
  'cost_usd',
  'cost_source',
  'search_cost_usd',
  'prompt_tokens',
  'completion_tokens',
  'phase',
  'uid',
];

const rateLimited: ProviderRateLimited = {
  event: 'provider_rate_limited',
  provider: 'OpenRouter',
  model: 'google/gemini-3-flash',
  code: 429,
  retry_after_s: 12,
  phase: 'chat',
  userId: '65f0c0ffee0000000000abcd',
};

const requestCost: ProviderRequestCost = {
  event: 'provider_request_cost',
  provider: 'openrouter',
  model: 'anthropic/claude-sonnet-5-5',
  cost_usd: 0.004213,
  cost_source: 'provider',
  search_cost_usd: 0,
  prompt_tokens: 1820,
  completion_tokens: 412,
  phase: 'chat',
  userId: '65f0c0ffee0000000000abcd',
};

function capture() {
  const lines: string[] = [];
  const write = jest.fn((line: string) => {
    lines.push(line);
    return true;
  });
  const parsed = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { lines, write, parsed };
}

describe('createEventEmitter', () => {
  it('writes nothing when disabled', () => {
    const { write } = capture();
    createEventEmitter({ enabled: false, write, salt: 'salt' }).emit(rateLimited);
    expect(write).not.toHaveBeenCalled();
  });

  it('emits exactly the rate-limit whitelist, one newline-terminated object per line', () => {
    const { lines, write, parsed } = capture();
    createEventEmitter({ enabled: true, write, salt: 'salt' }).emit(rateLimited);

    expect(lines).toHaveLength(1);
    expect(lines[0].endsWith('\n')).toBe(true);
    expect(lines[0].indexOf('\n')).toBe(lines[0].length - 1);
    const [record] = parsed();
    expect(Object.keys(record).sort()).toEqual([...RATE_LIMITED_KEYS].sort());
    expect(record).toMatchObject({
      event: 'provider_rate_limited',
      v: 1,
      provider: 'openrouter',
      code: 429,
      retry_after_s: 12,
      phase: 'chat',
    });
    expect(new Date(record.ts as string).toISOString()).toBe(record.ts);
  });

  it('emits exactly the request-cost whitelist', () => {
    const { write, parsed } = capture();
    createEventEmitter({ enabled: true, write, salt: 'salt' }).emit(requestCost);
    const [record] = parsed();
    expect(Object.keys(record).sort()).toEqual([...REQUEST_COST_KEYS].sort());
  });

  it('never copies a property outside the whitelist, and never writes tenant or the raw user id', () => {
    const { lines, write, parsed } = capture();
    const smuggled = {
      ...rateLimited,
      message: 'PROMPT-ECHO',
      error: 'PROMPT-ECHO',
      detail: 'PROMPT-ECHO',
      tenant: 'ja',
    } as ProviderRateLimited;
    createEventEmitter({ enabled: true, write, salt: 'salt' }).emit(smuggled);

    expect(Object.keys(parsed()[0]).sort()).toEqual([...RATE_LIMITED_KEYS].sort());
    expect(lines[0]).not.toContain('PROMPT-ECHO');
    expect(lines[0]).not.toContain('tenant');
    expect(lines[0]).not.toContain(rateLimited.userId);
  });

  it('derives uid as the first 16 hex of HMAC-SHA256(user id, salt)', () => {
    const { write, parsed } = capture();
    createEventEmitter({ enabled: true, write, salt: 'tenant-salt' }).emit(rateLimited);
    const expected = createHmac('sha256', 'tenant-salt')
      .update(rateLimited.userId as string)
      .digest('hex')
      .slice(0, 16);
    expect(parsed()[0].uid).toBe(expected);
  });

  it('omits uid without a salt', () => {
    for (const salt of [undefined, '']) {
      const { write, parsed } = capture();
      createEventEmitter({ enabled: true, write, salt }).emit(rateLimited);
      expect(parsed()[0]).not.toHaveProperty('uid');
    }
  });

  it('omits uid without a user id', () => {
    const { write, parsed } = capture();
    createEventEmitter({ enabled: true, write, salt: 'salt' }).emit({
      ...rateLimited,
      userId: undefined,
    });
    expect(parsed()[0]).not.toHaveProperty('uid');
  });

  it('bounds values that do not fit the schema instead of passing them through', () => {
    const { write, parsed } = capture();
    createEventEmitter({ enabled: true, write }).emit({
      ...rateLimited,
      provider: 'x'.repeat(500),
      code: Number.NaN,
      retry_after_s: Number.POSITIVE_INFINITY,
      phase: 'free text' as ProviderRateLimited['phase'],
    });
    const [record] = parsed();
    expect((record.provider as string).length).toBe(64);
    expect(record.code).toBeNull();
    expect(record.retry_after_s).toBeNull();
    expect(record.phase).toBe('unknown');
  });

  it('writes null for a cost source outside the schema instead of guessing one', () => {
    const { write, parsed } = capture();
    createEventEmitter({ enabled: true, write }).emit({
      ...requestCost,
      cost_source: 'guess' as ProviderRequestCost['cost_source'],
    });
    expect(parsed()[0].cost_source).toBeNull();
  });

  it.each(['provider', 'table', 'default'] as const)('writes the cost source %s', (source) => {
    const { write, parsed } = capture();
    createEventEmitter({ enabled: true, write }).emit({ ...requestCost, cost_source: source });
    expect(parsed()[0].cost_source).toBe(source);
  });

  it('drops an event with an unknown discriminator instead of writing it as another event', () => {
    const { write } = capture();
    const logger = { debug: jest.fn() };
    createEventEmitter({ enabled: true, write, logger }).emit({
      ...rateLimited,
      event: 'provider_rate_limted',
    } as unknown as ProviderRateLimited);
    expect(write).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledTimes(1);
  });

  it('swallows a serialization failure and logs it at debug', () => {
    const { write } = capture();
    const logger = { debug: jest.fn() };
    const hostile = {
      ...rateLimited,
      get model(): string {
        throw new Error('getter exploded');
      },
    };
    const emitter = createEventEmitter({ enabled: true, write, logger });

    expect(() => emitter.emit(hostile)).not.toThrow();
    expect(write).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledTimes(1);
    expect(logger.debug.mock.calls[0][0]).not.toContain('getter exploded');
  });

  it('swallows a write failure', () => {
    const write = jest.fn(() => {
      throw new Error('EPIPE');
    });
    const emitter = createEventEmitter({ enabled: true, write, logger: { debug: jest.fn() } });
    expect(() => emitter.emit(rateLimited)).not.toThrow();
  });
});

describe('createConfiguredEventEmitter', () => {
  it('builds nothing while events are off, the default', () => {
    const output = { write: jest.fn() };
    expect(createConfiguredEventEmitter({ config: {}, output })).toBeUndefined();
    expect(
      createConfiguredEventEmitter({
        config: { observability: { events: { enabled: false } } },
        output,
      }),
    ).toBeUndefined();
  });

  it('writes to the given output once enabled', () => {
    const output = { write: jest.fn() };
    const events = createConfiguredEventEmitter({
      config: { observability: { events: { enabled: true } } },
      output,
    });
    events?.emit(requestCost);
    expect(output.write).toHaveBeenCalledTimes(1);
  });
});
