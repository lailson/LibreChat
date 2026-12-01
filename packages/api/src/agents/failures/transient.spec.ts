import { HumanMessage } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { Providers, getChatModelClass } from '@librechat/agents';
import { AsyncCaller } from '@langchain/core/utils/async_caller';
import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { BaseChatModelParams } from '@langchain/core/language_models/chat_models';
import type { ChatResult } from '@langchain/core/outputs';
import type { UsageMetadata } from '../../stream/interfaces/IJobStore';
import { withTransientRetry, isCreditCheckTimeout, createTransientRetryHandler } from './transient';
import { recordCollectedUsage } from '../usage';

const CREDIT_CHECK_TIMEOUT =
  'OpenRouter could not verify available credits for this request in time. Retry shortly.';

function providerError(status: number, message: string, extra: object = {}): Error {
  return Object.assign(new Error(message), { status, ...extra });
}

describe('isCreditCheckTimeout', () => {
  it.each([
    ['as a 400', providerError(400, CREDIT_CHECK_TIMEOUT)],
    ['as a 503', providerError(503, CREDIT_CHECK_TIMEOUT)],
    ['without a status', new Error(CREDIT_CHECK_TIMEOUT)],
  ])('recognizes the OpenRouter credit check timeout %s', (_name, error) => {
    expect(isCreditCheckTimeout(error)).toBe(true);
  });

  it.each([
    ['400', providerError(400, 'Invalid request')],
    ['a generic retry-shortly 400', providerError(400, 'Busy. Retry shortly.')],
    ['401 with the credit check text', providerError(401, CREDIT_CHECK_TIMEOUT)],
    ['402 with the credit check text', providerError(402, CREDIT_CHECK_TIMEOUT)],
    ['403 with the credit check text', providerError(403, CREDIT_CHECK_TIMEOUT)],
    [
      'insufficient_quota with the credit check text',
      providerError(429, CREDIT_CHECK_TIMEOUT, { code: 'insufficient_quota' }),
    ],
    [
      'insufficient credits with the credit check text',
      providerError(400, `Insufficient credits. ${CREDIT_CHECK_TIMEOUT}`),
    ],
    [
      'out of credits with the credit check text',
      providerError(429, `Out of credits. ${CREDIT_CHECK_TIMEOUT}`),
    ],
    [
      'quota exhausted with the credit check text',
      providerError(429, `Quota exhausted. ${CREDIT_CHECK_TIMEOUT}`),
    ],
    [
      'a content rejection with the credit check text',
      providerError(400, CREDIT_CHECK_TIMEOUT, { code: 'content_filter' }),
    ],
    ['429', providerError(429, 'Too many requests')],
    ['503', providerError(503, 'Service unavailable')],
    ['not an error', 'nope'],
  ])('does not take %s for the credit check timeout', (_name, error) => {
    expect(isCreditCheckTimeout(error)).toBe(false);
  });
});

describe('createTransientRetryHandler', () => {
  function callerWith(handler = createTransientRetryHandler()): AsyncCaller {
    return new AsyncCaller({ maxRetries: 6, onFailedAttempt: handler });
  }

  function flaky(): jest.Mock {
    return jest
      .fn()
      .mockRejectedValueOnce(providerError(400, CREDIT_CHECK_TIMEOUT))
      .mockResolvedValue('ok');
  }

  it('retries the credit check timeout once, which the default policy refuses as a 400', async () => {
    const onRetry = jest.fn();
    const attempt = flaky();

    await expect(callerWith(createTransientRetryHandler({ onRetry })).call(attempt)).resolves.toBe(
      'ok',
    );

    expect(attempt).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows the second credit check timeout instead of retrying again', async () => {
    const second = providerError(400, CREDIT_CHECK_TIMEOUT);
    const attempt = jest
      .fn()
      .mockRejectedValueOnce(providerError(400, CREDIT_CHECK_TIMEOUT))
      .mockRejectedValueOnce(second)
      .mockResolvedValueOnce('never');

    await expect(callerWith().call(attempt)).rejects.toBe(second);

    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['401 with the credit check text', providerError(401, CREDIT_CHECK_TIMEOUT)],
    ['402 with the credit check text', providerError(402, CREDIT_CHECK_TIMEOUT)],
    ['403 with the credit check text', providerError(403, CREDIT_CHECK_TIMEOUT)],
    ['402 insufficient credits', providerError(402, 'Insufficient credits')],
    [
      'insufficient_quota with the credit check text',
      providerError(429, CREDIT_CHECK_TIMEOUT, { code: 'insufficient_quota' }),
    ],
    ['a plain 400', providerError(400, 'Invalid request')],
    ['a generic retry-shortly 400', providerError(400, 'Busy. Retry shortly.')],
    ['a content rejection', providerError(400, CREDIT_CHECK_TIMEOUT, { code: 'content_filter' })],
  ])('never retries %s', async (_name, error) => {
    const attempt = jest.fn().mockRejectedValueOnce(error).mockResolvedValueOnce('never');

    await expect(callerWith().call(attempt)).rejects.toBeDefined();

    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Out of credits', providerError(429, `Out of credits. ${CREDIT_CHECK_TIMEOUT}`)],
    ['Quota exhausted', providerError(429, `Quota exhausted. ${CREDIT_CHECK_TIMEOUT}`)],
  ])('keeps the default stop on a 429 saying %s, even with the sentence', async (_name, error) => {
    const onRetry = jest.fn();
    const attempt = jest.fn().mockRejectedValueOnce(error).mockResolvedValueOnce('never');

    await expect(
      callerWith(createTransientRetryHandler({ onRetry })).call(attempt),
    ).rejects.toBeDefined();

    expect(attempt).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it.each([
    ['a 429', 429],
    ['a 400', 400],
  ])('keeps the refusal of %s whose Retry-After is long', async (_name, status) => {
    const onRetry = jest.fn();
    const error = providerError(status, CREDIT_CHECK_TIMEOUT, {
      headers: { 'retry-after': '120' },
    });
    const attempt = jest.fn().mockRejectedValueOnce(error).mockResolvedValueOnce('never');

    await expect(
      callerWith(createTransientRetryHandler({ onRetry })).call(attempt),
    ).rejects.toBeDefined();

    expect(attempt).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('still retries the credit check timeout once with a short Retry-After', async () => {
    const onRetry = jest.fn();
    const attempt = jest
      .fn()
      .mockRejectedValueOnce(
        providerError(400, CREDIT_CHECK_TIMEOUT, { headers: { 'retry-after': '2' } }),
      )
      .mockResolvedValueOnce('ok');

    await expect(callerWith(createTransientRetryHandler({ onRetry })).call(attempt)).resolves.toBe(
      'ok',
    );

    expect(attempt).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('leaves already-transient failures to the default policy, without spending the budget', async () => {
    const onRetry = jest.fn();
    const attempt = jest
      .fn()
      .mockRejectedValueOnce(providerError(503, CREDIT_CHECK_TIMEOUT))
      .mockRejectedValueOnce(providerError(503, CREDIT_CHECK_TIMEOUT))
      .mockResolvedValueOnce('ok');

    await expect(callerWith(createTransientRetryHandler({ onRetry })).call(attempt)).resolves.toBe(
      'ok',
    );

    expect(attempt).toHaveBeenCalledTimes(3);
    expect(onRetry).not.toHaveBeenCalled();
  });

  /** Pins @langchain/core's default: a pure 5xx or a 429 with a short Retry-After is retried. */
  it.each([
    ['a pure 502', providerError(502, 'Bad gateway')],
    ['a pure 503', providerError(503, 'Service unavailable')],
    ['a pure 504', providerError(504, 'Gateway timeout')],
    [
      'a 429 with a short Retry-After',
      providerError(429, 'Slow down', { headers: { 'retry-after': '1' } }),
    ],
  ])('keeps the default policy retrying %s', async (_name, error) => {
    const attempt = jest.fn().mockRejectedValueOnce(error).mockResolvedValueOnce('ok');

    await expect(callerWith().call(attempt)).resolves.toBe('ok');

    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it('allows one extra attempt per request across the primary client and its fallback', async () => {
    const handler = createTransientRetryHandler();
    const primaryAttempt = flaky();
    const fallbackAttempt = flaky();

    await expect(callerWith(handler).call(primaryAttempt)).resolves.toBe('ok');
    await expect(callerWith(handler).call(fallbackAttempt)).rejects.toBeDefined();

    expect(primaryAttempt).toHaveBeenCalledTimes(2);
    expect(fallbackAttempt).toHaveBeenCalledTimes(1);
  });

  /** Builds the primary and fallback callers the way a run does, from `withTransientRetry`. */
  function primaryAndFallback(
    handler: ReturnType<typeof createTransientRetryHandler>,
    primaryRetries: number,
    fallbackRetries: number,
  ): [AsyncCaller, AsyncCaller] {
    const options = withTransientRetry(
      {
        maxRetries: primaryRetries,
        fallbacks: [{ clientOptions: { maxRetries: fallbackRetries } }],
      },
      handler,
    );
    const fallbackOptions = options.fallbacks?.[0]?.clientOptions as {
      maxRetries: number;
      onFailedAttempt?: typeof handler;
    };
    expect(options.onFailedAttempt).toBe(handler);
    expect(fallbackOptions.onFailedAttempt).toBe(handler);
    return [
      new AsyncCaller({ maxRetries: options.maxRetries, onFailedAttempt: options.onFailedAttempt }),
      new AsyncCaller({
        maxRetries: fallbackOptions.maxRetries,
        onFailedAttempt: fallbackOptions.onFailedAttempt,
      }),
    ];
  }

  it('keeps the extra attempt for a fallback when the primary client allows no retries', async () => {
    const onRetry = jest.fn();
    const [primary, fallback] = primaryAndFallback(createTransientRetryHandler({ onRetry }), 0, 2);
    const primaryAttempt = jest.fn().mockRejectedValue(providerError(400, CREDIT_CHECK_TIMEOUT));
    const fallbackAttempt = flaky();

    await expect(primary.call(primaryAttempt)).rejects.toBeDefined();
    await expect(fallback.call(fallbackAttempt)).resolves.toBe('ok');

    expect(primaryAttempt).toHaveBeenCalledTimes(1);
    expect(fallbackAttempt).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('keeps the extra attempt for a fallback when the primary spent its retries in the same call', async () => {
    const onRetry = jest.fn();
    const [primary, fallback] = primaryAndFallback(createTransientRetryHandler({ onRetry }), 1, 2);
    const timeout = providerError(400, CREDIT_CHECK_TIMEOUT);
    const primaryAttempt = jest
      .fn()
      .mockRejectedValueOnce(providerError(503, 'Service unavailable'))
      .mockRejectedValueOnce(timeout)
      .mockResolvedValueOnce('never');
    const fallbackAttempt = flaky();

    await expect(primary.call(primaryAttempt)).rejects.toBe(timeout);
    await expect(fallback.call(fallbackAttempt)).resolves.toBe('ok');

    expect(primaryAttempt).toHaveBeenCalledTimes(2);
    expect(fallbackAttempt).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('does not announce an extra attempt that the caller has no retry left to make', async () => {
    const onRetry = jest.fn();
    const caller = new AsyncCaller({
      maxRetries: 1,
      onFailedAttempt: createTransientRetryHandler({ onRetry }),
    });
    const attempt = jest
      .fn()
      .mockRejectedValueOnce(providerError(503, 'Service unavailable'))
      .mockRejectedValueOnce(providerError(400, CREDIT_CHECK_TIMEOUT))
      .mockResolvedValueOnce('never');

    await expect(caller.call(attempt)).rejects.toBeDefined();

    expect(attempt).toHaveBeenCalledTimes(2);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('gives the next request a fresh budget', async () => {
    await expect(callerWith(createTransientRetryHandler()).call(flaky())).resolves.toBe('ok');
    await expect(callerWith(createTransientRetryHandler()).call(flaky())).resolves.toBe('ok');
  });
});

/** A chat model whose request goes through LangChain's caller, as the provider clients' do. */
class ProviderModel extends BaseChatModel {
  constructor(
    fields: BaseChatModelParams,
    private readonly openResponse: () => Promise<AsyncGenerator<string>>,
  ) {
    super(fields);
  }

  _llmType(): string {
    return 'provider-test';
  }

  async *_streamResponseChunks(): AsyncGenerator<ChatGenerationChunk> {
    const response = await this.caller.call(this.openResponse);
    for await (const text of response) {
      yield new ChatGenerationChunk({ text, message: new AIMessageChunk(text) });
    }
  }

  async _generate(): Promise<ChatResult> {
    const response = await this.caller.call(this.openResponse);
    let text = '';
    for await (const token of response) {
      text += token;
    }
    const message = new AIMessage({
      content: text,
      usage_metadata: { input_tokens: 100, output_tokens: 50, total_tokens: 150 },
    });
    return { generations: [{ text, message }] };
  }
}

async function* tokens(...values: string[]): AsyncGenerator<string> {
  for (const value of values) {
    yield value;
  }
}

describe('transient retry inside a model call', () => {
  it('does not retry once the first token has streamed', async () => {
    async function* breaksAfterFirstToken(): AsyncGenerator<string> {
      yield 'Hel';
      throw providerError(400, CREDIT_CHECK_TIMEOUT);
    }
    const openResponse = jest.fn(async () => breaksAfterFirstToken());
    const model = new ProviderModel(
      withTransientRetry({ maxRetries: 6 }, createTransientRetryHandler()),
      openResponse,
    );

    const received: string[] = [];
    await expect(
      (async () => {
        for await (const chunk of await model.stream('hi')) {
          received.push(String(chunk.content));
        }
      })(),
    ).rejects.toThrow(CREDIT_CHECK_TIMEOUT);

    expect(received).toEqual(['Hel']);
    expect(openResponse).toHaveBeenCalledTimes(1);
  });

  it('starts the model once and collects one usage entry for a retried request', async () => {
    const openResponse = jest
      .fn<Promise<AsyncGenerator<string>>, []>()
      .mockRejectedValueOnce(providerError(400, CREDIT_CHECK_TIMEOUT))
      .mockImplementationOnce(async () => tokens('Hello'));
    const starts = jest.fn();
    const collectedUsage: UsageMetadata[] = [];
    const model = new ProviderModel(
      withTransientRetry(
        {
          maxRetries: 6,
          callbacks: [
            {
              handleChatModelStart: starts,
              handleLLMEnd(output) {
                const message = (output.generations[0]?.[0] as { message?: AIMessage }).message;
                if (message?.usage_metadata != null) {
                  collectedUsage.push(message.usage_metadata as UsageMetadata);
                }
              },
            },
          ],
        },
        createTransientRetryHandler(),
      ),
      openResponse,
    );

    await expect(model.invoke('hi')).resolves.toMatchObject({ content: 'Hello' });

    const spendTokens = jest.fn().mockResolvedValue(undefined);
    const spendStructuredTokens = jest.fn().mockResolvedValue(undefined);
    await recordCollectedUsage(
      { spendTokens, spendStructuredTokens },
      {
        user: 'user-1',
        conversationId: 'convo-1',
        model: 'provider-test',
        context: 'message',
        balance: { enabled: true },
        transactions: { enabled: true },
        collectedUsage,
      },
    );

    expect(openResponse).toHaveBeenCalledTimes(2);
    expect(starts).toHaveBeenCalledTimes(1);
    expect(collectedUsage).toHaveLength(1);
    expect(spendTokens).toHaveBeenCalledTimes(1);
    expect(spendTokens).toHaveBeenCalledWith(expect.objectContaining({ user: 'user-1' }), {
      promptTokens: 100,
      completionTokens: 50,
    });
  });
});

describe('the agents OpenRouter client', () => {
  const completion = {
    id: 'gen-1',
    object: 'chat.completion',
    created: 1,
    model: 'openai/gpt-test',
    choices: [
      { index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
  };

  function jsonResponse(status: number, body: object): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }

  function creditCheckTimeout(status: number): Response {
    return jsonResponse(status, { error: { message: CREDIT_CHECK_TIMEOUT, code: status } });
  }

  function openRouterClient(fetchImpl: jest.Mock) {
    const ChatOpenRouter = getChatModelClass(Providers.OPENROUTER);
    return new ChatOpenRouter(
      withTransientRetry(
        {
          model: 'openai/gpt-test',
          apiKey: 'test-key',
          streaming: false,
          configuration: { baseURL: 'https://openrouter.test/api/v1', fetch: fetchImpl },
        },
        createTransientRetryHandler(),
      ) as ConstructorParameters<typeof ChatOpenRouter>[0],
    );
  }

  it('makes exactly one extra request for a credit check timeout, with no SDK retry inside', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(creditCheckTimeout(400))
      .mockResolvedValueOnce(jsonResponse(200, completion));

    const result = await openRouterClient(fetchImpl).invoke([new HumanMessage('hi')]);

    expect(result.content).toBe('Hello');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('shows the second credit check timeout after exactly one extra request', async () => {
    const fetchImpl = jest.fn().mockImplementation(async () => creditCheckTimeout(400));

    await expect(openRouterClient(fetchImpl).invoke([new HumanMessage('hi')])).rejects.toThrow(
      /could not verify available credits/,
    );

    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  function sseResponse(events: Array<object | string>): Response {
    const body = events
      .map((event) => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`)
      .join('');
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }

  const chunk = (content: string) => ({
    id: 'gen-1',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'openai/gpt-test',
    choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
  });

  function streamingClient(fetchImpl: jest.Mock) {
    const ChatOpenRouter = getChatModelClass(Providers.OPENROUTER);
    return new ChatOpenRouter(
      withTransientRetry(
        {
          model: 'openai/gpt-test',
          apiKey: 'test-key',
          streaming: true,
          configuration: { baseURL: 'https://openrouter.test/api/v1', fetch: fetchImpl },
        },
        createTransientRetryHandler(),
      ) as ConstructorParameters<typeof ChatOpenRouter>[0],
    );
  }

  async function collect(stream: AsyncIterable<{ content: unknown }>): Promise<string> {
    let text = '';
    for await (const part of stream) {
      text += String(part.content);
    }
    return text;
  }

  it('streaming: a credit check timeout before the first chunk costs exactly one extra request', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(creditCheckTimeout(400))
      .mockResolvedValueOnce(sseResponse([chunk('Hel'), chunk('lo'), '[DONE]']));

    const text = await collect(await streamingClient(fetchImpl).stream([new HumanMessage('hi')]));

    expect(text).toBe('Hello');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('streaming: an error after the first chunk is not retried', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        sseResponse([chunk('Hel'), { error: { message: CREDIT_CHECK_TIMEOUT, code: 400 } }]),
      )
      .mockResolvedValue(sseResponse([chunk('never'), '[DONE]']));

    const received: string[] = [];
    await expect(
      (async () => {
        for await (const part of await streamingClient(fetchImpl).stream([
          new HumanMessage('hi'),
        ])) {
          received.push(String(part.content));
        }
      })(),
    ).rejects.toThrow();

    expect(received[0]).toBe('Hel');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not retry a 402 that carries the same sentence', async () => {
    const fetchImpl = jest.fn().mockImplementation(async () => creditCheckTimeout(402));

    await expect(openRouterClient(fetchImpl).invoke([new HumanMessage('hi')])).rejects.toThrow();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('withTransientRetry', () => {
  it('installs the same request handler on the client and on every fallback', () => {
    const handler = createTransientRetryHandler();
    const options = withTransientRetry(
      { model: 'a', fallbacks: [{ provider: 'openai', clientOptions: { model: 'b' } }] },
      handler,
    );

    expect(options.onFailedAttempt).toBe(handler);
    expect(options.fallbacks?.[0]?.clientOptions?.onFailedAttempt).toBe(handler);
  });

  it('keeps a handler the configuration already set, on the client and its fallbacks', () => {
    const own = jest.fn();
    const options = withTransientRetry(
      { onFailedAttempt: own, fallbacks: [{ clientOptions: { model: 'b' } }] },
      createTransientRetryHandler(),
    );

    expect(options.onFailedAttempt).toBe(own);
    expect(options.fallbacks?.[0]?.clientOptions?.onFailedAttempt).toBeUndefined();
  });

  it('installs the handler on a client that allows no retries, which then spends nothing', () => {
    const handler = createTransientRetryHandler();

    expect(withTransientRetry({ maxRetries: 0 }, handler).onFailedAttempt).toBe(handler);
  });

  it('leaves the options untouched when the retry is off', () => {
    const options = { model: 'a' };

    expect(withTransientRetry(options, undefined)).toBe(options);
  });
});
