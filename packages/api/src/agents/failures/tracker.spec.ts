import { ChatOpenAI } from '@langchain/openai';
import type { CallbackHandlerMethods as BaseCallbackHandlerMethodsClass } from '@langchain/core/callbacks/base';
import { createModelErrorTracker, MAX_CALLS_IN_FLIGHT } from './tracker';

describe('createModelErrorTracker', () => {
  it('returns the exact model error that terminates the graph', () => {
    const tracker = createModelErrorTracker();
    const error = new Error('provider failed');

    tracker.callback.handleLLMError(error);

    expect(tracker.getUpstreamModelError(error)).toBe(error);
  });

  it('returns the tracked error through standard cause and aggregate chains', () => {
    const tracker = createModelErrorTracker();
    const providerError = new Error('provider failed');
    tracker.callback.handleLLMError(providerError);

    const terminal = new Error('graph failed', {
      cause: { errors: [new Error('other failure'), providerError] },
    });

    expect(tracker.getUpstreamModelError(terminal)).toBe(providerError);
  });

  it('does not classify a later graph failure after a recovered model attempt', () => {
    const tracker = createModelErrorTracker();
    tracker.callback.handleLLMError(new Error('recovered provider attempt'));

    expect(tracker.getUpstreamModelError(new Error('checkpoint failed'))).toBeNull();
  });

  it('returns the terminal fallback error when multiple attempts were observed', () => {
    const tracker = createModelErrorTracker();
    const primaryError = new Error('primary failed');
    const fallbackError = new Error('fallback failed');
    tracker.callback.handleLLMError(primaryError);
    tracker.callback.handleLLMError(fallbackError);

    expect(tracker.getUpstreamModelError(fallbackError)).toBe(fallbackError);
  });

  it('fails closed for primitive errors and throwing properties', () => {
    const tracker = createModelErrorTracker();
    tracker.callback.handleLLMError('provider failed');
    const hostile = {};
    Object.defineProperties(hostile, {
      cause: {
        get() {
          throw new Error('cause getter failed');
        },
      },
      errors: {
        get() {
          throw new Error('errors getter failed');
        },
      },
    });

    expect(tracker.getUpstreamModelError('provider failed')).toBeNull();
    expect(tracker.getUpstreamModelError(hostile)).toBeNull();
  });

  it('terminates on cyclic error graphs', () => {
    const tracker = createModelErrorTracker();
    const first: Error & { cause?: unknown } = new Error('first');
    const second: Error & { cause?: unknown } = new Error('second');
    first.cause = second;
    second.cause = first;

    expect(tracker.getUpstreamModelError(first)).toBeNull();
  });

  it('caps property reads on an excessively deep cause chain', () => {
    const tracker = createModelErrorTracker();
    let propertyReads = 0;
    let cause: object | undefined;
    for (let depth = 0; depth < 1_000; depth += 1) {
      const nextCause = cause;
      cause = Object.defineProperties(
        {},
        {
          cause: {
            get() {
              propertyReads += 1;
              return nextCause;
            },
          },
          errors: {
            get() {
              propertyReads += 1;
              return undefined;
            },
          },
        },
      );
    }

    expect(tracker.getUpstreamModelError(cause)).toBeNull();
    expect(propertyReads).toBeLessThanOrEqual(64);
  });

  it('caps aggregate entry reads across a hostile wide graph', () => {
    const tracker = createModelErrorTracker();
    let indexReads = 0;
    const errors = new Proxy(
      Array.from({ length: 100_000 }, () => null),
      {
        get(target, property, receiver) {
          if (typeof property === 'string' && /^\d+$/.test(property)) {
            indexReads += 1;
          }
          return Reflect.get(target, property, receiver);
        },
      },
    );

    expect(tracker.getUpstreamModelError({ errors })).toBeNull();
    expect(indexReads).toBeLessThanOrEqual(32);
  });

  it('prioritizes a deep cause chain over aggregate breadth', () => {
    const tracker = createModelErrorTracker();
    const providerError = new Error('provider failed');
    tracker.callback.handleLLMError(providerError);
    const errors = Array.from({ length: 1_000 }, () => new Error('aggregate failure'));

    let terminal: Error & { cause?: unknown } = new Error('terminal');
    const root = terminal;
    for (let depth = 0; depth < 29; depth += 1) {
      const next: Error & { cause?: unknown } = new Error(`wrapper ${depth}`);
      terminal.cause = next;
      terminal = next;
    }
    terminal.cause = providerError;

    expect(
      tracker.getUpstreamModelError({
        errors,
        cause: root,
      }),
    ).toBe(providerError);
  });
});

describe('createModelErrorTracker model identity', () => {
  it('attributes a model error to the provider and model that started the call', () => {
    const tracker = createModelErrorTracker();
    const error = new Error('provider failed');

    tracker.callback.handleChatModelStart({}, [], 'run-1', undefined, undefined, undefined, {
      ls_provider: 'openrouter',
      ls_model_name: 'anthropic/claude-sonnet',
    });
    tracker.callback.handleLLMError(error, 'run-1');

    expect(tracker.getModelIdentity(error)).toEqual({
      provider: 'openrouter',
      model: 'anthropic/claude-sonnet',
    });
  });

  it('returns no identity for an error whose call was never seen starting', () => {
    const tracker = createModelErrorTracker();
    const error = new Error('provider failed');
    tracker.callback.handleLLMError(error, 'unknown-run');

    expect(tracker.getModelIdentity(error)).toBeUndefined();
  });

  it('forgets a finished call', () => {
    const tracker = createModelErrorTracker();
    const error = new Error('provider failed');
    tracker.callback.handleChatModelStart({}, [], 'run-1', undefined, undefined, undefined, {
      ls_provider: 'openai',
      ls_model_name: 'gpt-5',
    });
    tracker.callback.handleLLMEnd({}, 'run-1');
    tracker.callback.handleLLMError(error, 'run-1');

    expect(tracker.getModelIdentity(error)).toBeUndefined();
  });

  it.each([
    ['multi-line', 'openai\nPRIVATE'],
    ['spaced', 'my model with PRIVATE words'],
    ['too long', 'm'.repeat(129)],
    ['outside the name charset', 'gpt-5;rm'],
  ])('reports a %s provider or model as other', (_name, value) => {
    const tracker = createModelErrorTracker();
    const error = new Error('provider failed');
    tracker.callback.handleChatModelStart({}, [], 'run-1', undefined, undefined, undefined, {
      ls_provider: value,
      ls_model_name: value,
    });
    tracker.callback.handleLLMError(error, 'run-1');

    expect(tracker.getModelIdentity(error)).toEqual({ provider: 'other', model: 'other' });
  });

  it('keeps model names with the usual separators', () => {
    const tracker = createModelErrorTracker();
    const error = new Error('provider failed');
    tracker.callback.handleChatModelStart({}, [], 'run-1', undefined, undefined, undefined, {
      ls_provider: 'openai',
      ls_model_name: 'org/model-1.5:free@20240620',
    });
    tracker.callback.handleLLMError(error, 'run-1');

    expect(tracker.getModelIdentity(error)).toEqual({
      provider: 'openai',
      model: 'org/model-1.5:free@20240620',
    });
  });

  it('receives provider and model from the pinned LangChain OpenAI client', async () => {
    const tracker = createModelErrorTracker();
    const model = new ChatOpenAI({
      model: 'gpt-test-model',
      apiKey: 'test-key',
      maxRetries: 0,
      callbacks: [tracker.callback as unknown as BaseCallbackHandlerMethodsClass],
      configuration: {
        fetch: async () =>
          new Response(JSON.stringify({ error: { message: 'bad', code: 'invalid_request' } }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          }),
      },
    });

    const error = await model.invoke('hi').then(
      () => undefined,
      (failure: unknown) => failure,
    );

    expect(error).toBeInstanceOf(Error);
    expect(tracker.getUpstreamModelError(error)).toBe(error);
    expect(tracker.getModelIdentity(error as object)).toEqual({
      provider: 'openai',
      model: 'gpt-test-model',
    });
  });

  it('bounds the calls it remembers, dropping the oldest first', () => {
    const tracker = createModelErrorTracker();
    const startCall = (runId: string) =>
      tracker.callback.handleChatModelStart({}, [], runId, undefined, undefined, undefined, {
        ls_provider: 'openai',
        ls_model_name: runId,
      });
    for (let index = 0; index <= MAX_CALLS_IN_FLIGHT; index += 1) {
      startCall(`run-${index}`);
    }
    const oldest = new Error('oldest failed');
    const newest = new Error('newest failed');

    tracker.callback.handleLLMError(oldest, 'run-0');
    tracker.callback.handleLLMError(newest, `run-${MAX_CALLS_IN_FLIGHT}`);

    expect(tracker.getModelIdentity(oldest)).toBeUndefined();
    expect(tracker.getModelIdentity(newest)).toEqual({
      provider: 'openai',
      model: `run-${MAX_CALLS_IN_FLIGHT}`,
    });
  });
});
