import { ChatGenerationChunk } from '@langchain/core/outputs';
import { AsyncCaller } from '@langchain/core/utils/async_caller';
import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { BaseChatModelParams } from '@langchain/core/language_models/chat_models';
import type { ChatResult } from '@langchain/core/outputs';
import type { UsageMetadata } from '../../stream/interfaces/IJobStore';
import {
  classifyProviderFailure,
  createTransientRetryHandler,
  withTransientRetry,
} from './transient';
import { recordCollectedUsage } from '../usage';

const CREDIT_CHECK_TIMEOUT =
  'OpenRouter could not verify available credits for this request in time. Retry shortly.';

function providerError(status: number, message: string, extra: object = {}): Error {
  return Object.assign(new Error(message), { status, ...extra });
}

describe('classifyProviderFailure', () => {
  it.each([
    [
      'the OpenRouter credit check timeout, whatever its status',
      providerError(402, CREDIT_CHECK_TIMEOUT),
    ],
    ['a bare retry-shortly sentence', providerError(500, 'Upstream busy. Retry shortly.')],
    ['429', providerError(429, 'Too many requests')],
    ['502', providerError(502, 'Bad gateway')],
    ['503', providerError(503, 'Service unavailable')],
    ['504', providerError(504, 'Gateway timeout')],
  ])('classifies %s as transient', (_name, error) => {
    expect(classifyProviderFailure(error)).toBe('transient');
  });

  it.each([
    ['400', providerError(400, 'Invalid request')],
    ['401', providerError(401, 'Invalid API key')],
    ['402 insufficient credits', providerError(402, 'Insufficient credits')],
    ['403', providerError(403, 'Forbidden')],
    [
      'a content rejection, even one that says to retry',
      providerError(400, 'Retry shortly', { code: 'content_filter' }),
    ],
  ])('classifies %s as definitive', (_name, error) => {
    expect(classifyProviderFailure(error)).toBe('definitive');
  });

  it('leaves other failures unclassified', () => {
    expect(classifyProviderFailure(providerError(500, 'Internal error'))).toBe('unknown');
    expect(classifyProviderFailure(new Error('socket hang up'))).toBe('unknown');
    expect(classifyProviderFailure('nope')).toBe('unknown');
  });
});

describe('createTransientRetryHandler', () => {
  function callerWith(onRetry?: (error: unknown) => void): AsyncCaller {
    return new AsyncCaller({
      maxRetries: 6,
      onFailedAttempt: createTransientRetryHandler({ onRetry }),
    });
  }

  it('retries once when the provider says to retry shortly', async () => {
    const onRetry = jest.fn();
    const attempt = jest
      .fn()
      .mockRejectedValueOnce(providerError(402, CREDIT_CHECK_TIMEOUT))
      .mockResolvedValueOnce('ok');

    await expect(callerWith(onRetry).call(attempt)).resolves.toBe('ok');

    expect(attempt).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows the second failure instead of retrying again', async () => {
    const second = providerError(402, CREDIT_CHECK_TIMEOUT);
    const attempt = jest
      .fn()
      .mockRejectedValueOnce(providerError(402, CREDIT_CHECK_TIMEOUT))
      .mockRejectedValueOnce(second)
      .mockResolvedValueOnce('never');

    await expect(callerWith().call(attempt)).rejects.toBe(second);

    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['402 insufficient credits', providerError(402, 'Insufficient credits')],
    ['400', providerError(400, 'Invalid request')],
    ['401', providerError(401, 'Invalid API key')],
    ['403', providerError(403, 'Forbidden')],
    ['a content rejection', providerError(400, 'Retry shortly', { code: 'content_filter' })],
  ])('never retries %s', async (_name, error) => {
    const attempt = jest.fn().mockRejectedValueOnce(error).mockResolvedValueOnce('never');

    await expect(callerWith().call(attempt)).rejects.toBe(error);

    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('gives each caller its own single retry', async () => {
    const handler = createTransientRetryHandler();
    const first = new AsyncCaller({ maxRetries: 6, onFailedAttempt: handler });
    const second = new AsyncCaller({ maxRetries: 6, onFailedAttempt: handler });
    const flaky = () =>
      jest
        .fn()
        .mockRejectedValueOnce(providerError(402, CREDIT_CHECK_TIMEOUT))
        .mockResolvedValue('ok');

    await expect(first.call(flaky())).resolves.toBe('ok');
    await expect(second.call(flaky())).resolves.toBe('ok');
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
      throw providerError(503, CREDIT_CHECK_TIMEOUT);
    }
    const openResponse = jest.fn(async () => breaksAfterFirstToken());
    const model = new ProviderModel(withTransientRetry({ maxRetries: 6 }, true), openResponse);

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

  it('admits, reserves and settles the balance once for a retried request', async () => {
    const openResponse = jest
      .fn<Promise<AsyncGenerator<string>>, []>()
      .mockRejectedValueOnce(providerError(402, CREDIT_CHECK_TIMEOUT))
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
        true,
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

describe('withTransientRetry', () => {
  it('installs the handler on the client and on every fallback', () => {
    const options = withTransientRetry(
      { model: 'a', fallbacks: [{ provider: 'openai', clientOptions: { model: 'b' } }] },
      true,
    );

    expect(typeof options.onFailedAttempt).toBe('function');
    expect(typeof options.fallbacks?.[0]?.clientOptions?.onFailedAttempt).toBe('function');
  });

  it('keeps a handler the configuration already set', () => {
    const own = jest.fn();

    expect(withTransientRetry({ onFailedAttempt: own }, true).onFailedAttempt).toBe(own);
  });

  it('leaves the options untouched when disabled', () => {
    const options = { model: 'a' };

    expect(withTransientRetry(options, false)).toBe(options);
  });
});
