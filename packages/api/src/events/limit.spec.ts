import { createTerminalRunErrorObserver } from '../agents/failures/terminal';
import {
  parseRetryAfterSeconds,
  createRateLimitReporter,
  createAgentRateLimitReporter,
} from './limit';
import { createEventEmitter } from './emit';

const PROMPT = 'PRIVATE-USER-PROMPT: meu CPF e 123.456.789-00';

/** The shape the OpenAI v5 SDK throws (`APIError.generate`): status, fetch Headers, parsed body. */
function providerError(status: number, headers: Record<string, string> = {}) {
  return Object.assign(new Error(`${status} Provider echoed: ${PROMPT}`), {
    status,
    headers: new Headers({ ...headers, 'x-echo': PROMPT }),
    error: { message: PROMPT, metadata: { raw: PROMPT } },
  });
}

function setup({ enabled = true, salt = 'salt' }: { enabled?: boolean; salt?: string } = {}) {
  const lines: string[] = [];
  const events = createEventEmitter({
    enabled,
    salt,
    write: (line) => lines.push(line),
  });
  const observer = createTerminalRunErrorObserver({
    logger: { error: jest.fn() },
    source: '[test]',
    protectionEnabled: true,
    onUpstreamModelError: createRateLimitReporter({
      events,
      provider: 'OpenRouter',
      model: 'google/gemini-3-flash:free',
      phase: 'chat',
      userId: 'user-1',
    }),
  });
  /** What a run that fails terminally does: the model callback sees the provider error after
   * the SDK gave up, the graph rejects with it as the cause, and the host logs the rejection. */
  const failRun = (error: Error) => {
    observer.modelCallback.handleLLMError(error);
    observer.log(new Error('graph failed', { cause: error }));
  };
  return { lines, observer, failRun };
}

describe('provider_rate_limited through the terminal-run observer', () => {
  it('emits one line for a terminal 429 with Retry-After, and nothing from the provider payload', () => {
    const { lines, failRun } = setup();
    failRun(providerError(429, { 'retry-after': '12' }));

    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0]);
    expect(record).toMatchObject({
      event: 'provider_rate_limited',
      provider: 'openrouter',
      model: 'google/gemini-3-flash:free',
      code: 429,
      retry_after_s: 12,
      phase: 'chat',
    });
    expect(lines[0]).not.toContain('PRIVATE-USER-PROMPT');
    expect(lines[0]).not.toContain('123.456.789-00');
    expect(lines[0]).not.toContain('user-1');
  });

  it.each([503, 529])('emits the real code for overloaded status %i', (status) => {
    const { lines, failRun } = setup();
    failRun(providerError(status));
    expect(JSON.parse(lines[0])).toMatchObject({ code: status, retry_after_s: null });
  });

  it('emits nothing for a provider failure that is not a rate limit', () => {
    const { lines, failRun } = setup();
    failRun(providerError(500));
    failRun(providerError(400));
    expect(lines).toHaveLength(0);
  });

  it('emits nothing for a 429 the model callback never saw (a tool, not the provider)', () => {
    const { lines, observer } = setup();
    observer.log(new Error('tool failed', { cause: providerError(429) }));
    expect(lines).toHaveLength(0);
  });

  it('emits nothing when a user cancellation ends the run', () => {
    const { lines, observer } = setup();
    const controller = new AbortController();
    controller.abort();
    const abort = Object.assign(providerError(429), { name: 'AbortError' });
    observer.modelCallback.handleLLMError(abort);
    observer.log(abort, controller.signal);
    expect(lines).toHaveLength(0);
  });

  it('emits nothing when disabled, which is the default', () => {
    const { lines, failRun } = setup({ enabled: false });
    failRun(providerError(429));
    expect(lines).toHaveLength(0);
  });

  it('keeps the run failure path intact when the reporter throws', () => {
    const logger = { error: jest.fn() };
    const observer = createTerminalRunErrorObserver({
      logger,
      source: '[test]',
      protectionEnabled: true,
      onUpstreamModelError: () => {
        throw new Error('reporter exploded');
      },
    });
    const error = providerError(429);
    observer.modelCallback.handleLLMError(error);
    expect(() => observer.log(error)).not.toThrow();
    expect(logger.error).toHaveBeenCalledWith(
      '[test] Upstream model error',
      expect.objectContaining({ status: 429 }),
    );
  });

  it('reads Retry-After from a plain header record or an axios-style response', () => {
    const lines: string[] = [];
    const report = createRateLimitReporter({
      events: createEventEmitter({ enabled: true, write: (line) => lines.push(line) }),
      phase: 'chat',
    });
    report(Object.assign(new Error('x'), { status: 429, headers: { 'retry-after': '3' } }));
    report({ response: { status: 429, headers: { 'Retry-After': '4' } } });
    report({ status: 429, headers: { 'RETRY-AFTER': '5', 'x-other': '99' } });
    expect(lines.map((line) => JSON.parse(line).retry_after_s)).toEqual([3, 4, 5]);
    expect(JSON.parse(lines[0])).toMatchObject({ provider: 'unknown', model: 'unknown' });
  });
});

describe('parseRetryAfterSeconds', () => {
  const now = Date.parse('2026-10-24T13:02:00.000Z');

  it.each([
    [undefined, null],
    ['', null],
    ['12', 12],
    ['1.5', 1.5],
    ['-3', null],
    ['soon', null],
    ['abc 2030', null],
    ['x 5', null],
    ['24 Oct 2026 13:02:30 GMT', null],
    ['Sat, 24 Oct 2026 13:02:30 GMT', 30],
    ['Sat, 24 Oct 2026 13:01:00 GMT', 0],
  ])('parses %p as %p', (value, expected) => {
    expect(parseRetryAfterSeconds(value, now)).toBe(expected);
  });
});

describe('createRateLimitReporter user id', () => {
  it('hashes an ObjectId-like user id by its string form', () => {
    const lines: string[] = [];
    const events = createEventEmitter({ enabled: true, salt: 's', write: (l) => lines.push(l) });
    const id = { toString: () => '65f0c0ffee0000000000abcd' };
    createRateLimitReporter({ events, phase: 'chat', userId: id })({ status: 429 });
    createRateLimitReporter({ events, phase: 'chat', userId: '65f0c0ffee0000000000abcd' })({
      status: 429,
    });
    const [a, b] = lines.map((line) => JSON.parse(line).uid);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(a).toBe(b);
  });
});

describe('quota exhaustion is not a rate limit', () => {
  it.each([
    ['the OpenAI quota code', { status: 429, code: 'insufficient_quota' }],
    ['the quota code on the parsed body', { status: 429, error: { code: 'insufficient_quota' } }],
  ])('emits nothing for %s', (_label, error) => {
    const lines: string[] = [];
    createRateLimitReporter({
      events: createEventEmitter({ enabled: true, write: (line) => lines.push(line) }),
      phase: 'chat',
    })(error);
    expect(lines).toHaveLength(0);
  });

  /** The AsyncCaller decides `stop` by regex over the message; Groq's per-minute 429 links to
   * its billing page and Gemini's says "exceeded your current quota". Both are rate limits. */
  it.each([
    [
      'Groq TPM',
      'Rate limit reached. Please try again in 7.5s. https://console.groq.com/settings/billing',
    ],
    ['Gemini RPM', 'You exceeded your current quota, please check your plan and billing details'],
  ])(
    'still emits a %s 429 the AsyncCaller classified as stop by its message',
    (_label, message) => {
      const lines: string[] = [];
      createRateLimitReporter({
        events: createEventEmitter({ enabled: true, write: (line) => lines.push(line) }),
        phase: 'chat',
      })(Object.assign(new Error(message), { status: 429, rateLimitType: 'stop' }));
      expect(lines).toHaveLength(1);
      expect(lines[0]).not.toContain('billing');
    },
  );
});

describe('createAgentRateLimitReporter', () => {
  const output = () => {
    const lines: string[] = [];
    return { lines, write: (line: string) => lines.push(line) };
  };

  it.each([undefined, {}, { observability: { events: { enabled: false } } }])(
    'builds nothing while disabled (%p)',
    (config) => {
      expect(
        createAgentRateLimitReporter({ config, phase: 'chat', output: output() }),
      ).toBeUndefined();
    },
  );

  /** `provider_request_cost` labels a call with the provider the graph stamped on its
   *  usage row, which is the resolved `agent.provider`; the rate limit must match it. */
  it('labels the resolved provider, the same one the cost event carries', () => {
    const out = output();
    const report = createAgentRateLimitReporter({
      config: { observability: { events: { enabled: true } } },
      agent: {
        endpoint: 'OpenRouter',
        provider: 'openrouter',
        model: 'agent-model',
        model_parameters: { model: 'llama-4' },
      },
      phase: 'chat',
      userId: 'user-1',
      salt: 'salt',
      output: out,
    });
    report?.({ status: 429 });
    expect(JSON.parse(out.lines[0])).toMatchObject({
      provider: 'openrouter',
      model: 'llama-4',
      code: 429,
    });
  });

  it('labels the backing client of a custom endpoint, not its configured name', () => {
    const out = output();
    createAgentRateLimitReporter({
      config: { observability: { events: { enabled: true } } },
      agent: { endpoint: 'Groq', provider: 'openAI', model: 'llama-4' },
      phase: 'chat',
      output: out,
    })?.({ status: 429 });
    expect(JSON.parse(out.lines[0])).toMatchObject({ provider: 'openai' });
  });

  it('falls back to the endpoint when the provider is missing', () => {
    const out = output();
    createAgentRateLimitReporter({
      config: { observability: { events: { enabled: true } } },
      agent: { endpoint: 'Groq', model: 'llama-4' },
      phase: 'chat',
      output: out,
    })?.({ status: 429 });
    expect(JSON.parse(out.lines[0])).toMatchObject({ provider: 'groq' });
  });

  it('falls back to the agent model', () => {
    const out = output();
    createAgentRateLimitReporter({
      config: { observability: { events: { enabled: true } } },
      agent: { provider: 'anthropic', model: 'claude-x', model_parameters: {} },
      phase: 'chat',
      output: out,
    })?.({ status: 529 });
    expect(JSON.parse(out.lines[0])).toMatchObject({ provider: 'anthropic', model: 'claude-x' });
  });
});

describe('retry_after_s fallbacks', () => {
  const emitOne = (error: unknown) => {
    const lines: string[] = [];
    createRateLimitReporter({
      events: createEventEmitter({ enabled: true, write: (line) => lines.push(line) }),
      phase: 'chat',
    })(error);
    return JSON.parse(lines[0]).retry_after_s;
  };

  it('prefers Retry-After over the other hints', () => {
    expect(
      emitOne({
        status: 429,
        headers: new Headers({ 'retry-after': '7', 'retry-after-ms': '20000' }),
      }),
    ).toBe(7);
  });

  it('reads retry-after-ms when Retry-After is absent', () => {
    expect(emitOne({ status: 429, headers: new Headers({ 'retry-after-ms': '2500' }) })).toBe(2.5);
  });

  it('ignores the retryAfterMs the AsyncCaller can parse from the message', () => {
    expect(emitOne({ status: 429, rateLimitType: 'capacity', retryAfterMs: 20000 })).toBeNull();
  });
});

describe('status without an HTTP status field', () => {
  const emitted = (error: unknown) => {
    const lines: string[] = [];
    createRateLimitReporter({
      events: createEventEmitter({ enabled: true, write: (line) => lines.push(line) }),
      phase: 'chat',
    })(error);
    return lines.map((line) => JSON.parse(line).code);
  };

  it('reads the code of an error event sent inside an open stream (HTTP 200)', () => {
    /** What the OpenAI SDK throws for an SSE error frame: APIError(undefined, body). */
    const streamError = Object.assign(new Error(PROMPT), {
      status: undefined,
      error: { code: 429, message: PROMPT },
    });
    expect(emitted(streamError)).toEqual([429]);
  });

  it("reads Bedrock's $metadata.httpStatusCode", () => {
    const throttling = Object.assign(new Error('ThrottlingException'), {
      name: 'ThrottlingException',
      $metadata: { httpStatusCode: 429 },
    });
    expect(emitted(throttling)).toEqual([429]);
  });

  it('does not read a numeric business code as an HTTP status', () => {
    expect(emitted({ response: { status: 200 }, error: { code: 1302 } })).toEqual([]);
    expect(emitted({ error: { code: 4290 }, code: 'rate_limit_exceeded' })).toEqual([429]);
  });

  it('prefers an HTTP error status over a body code', () => {
    expect(emitted({ status: 500, error: { code: 429 } })).toEqual([]);
  });

  it('does not let a 200 that preceded a broken stream hide the body code', () => {
    expect(emitted({ response: { status: 200 }, error: { code: 429 } })).toEqual([429]);
    expect(emitted({ $metadata: { httpStatusCode: 200 }, error: { code: 529 } })).toEqual([529]);
  });

  it("reads LangChain's MODEL_RATE_LIMIT stamp when no status survived", () => {
    expect(emitted({ lc_error_code: 'MODEL_RATE_LIMIT' })).toEqual([429]);
  });

  it('ignores a string code that names no rate limit, and prototype keys', () => {
    expect(emitted({ error: { code: 'server_error' } })).toEqual([]);
    expect(emitted({ type: 'toString', code: 'constructor' })).toEqual([]);
  });

  it.each([
    ['overloaded_error', 529],
    ['rate_limit_error', 429],
  ])("reads Anthropic's %s stream frame (no HTTP status)", (type, code) => {
    /** `@anthropic-ai/sdk` core/streaming.js: APIError(undefined, body, undefined, headers, type). */
    const frame = Object.assign(new Error(PROMPT), {
      status: undefined,
      type,
      error: { type: 'error', error: { type, message: PROMPT } },
    });
    expect(emitted(frame)).toEqual([code]);
  });

  it("reads OpenAI's rate_limit_exceeded code on the error or its body", () => {
    expect(emitted({ code: 'rate_limit_exceeded' })).toEqual([429]);
    expect(emitted({ error: { code: 'rate_limit_exceeded' } })).toEqual([429]);
  });
});
