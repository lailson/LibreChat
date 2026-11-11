import { HumanMessage } from '@librechat/agents/langchain';
import {
  Run,
  Providers,
  GraphEvents,
  initializeModel,
  createContentAggregator,
} from '@librechat/agents';
import type { AIMessageChunk } from '@librechat/agents/langchain';
import type { AppConfig } from '@librechat/data-schemas';
import type { EventHandler } from '@librechat/agents';
import type { ProviderInitializeParams } from '~/types';
import { getProviderConfig } from '~/endpoints/config/providers';
import { withContentParts } from '~/endpoints/openai/parts';

/** `mistral-large-4` on api.mistral.ai, measured 2026-11-10: `content` is an array of parts. */
const thinkingPart = {
  type: 'thinking',
  thinking: [{ type: 'text', text: 'The user wants a short reply.' }],
  closed: true,
};
const mistralContent = [thinkingPart, { type: 'text', text: 'ok' }];

const baseURL = 'https://api.mistral.ai/v1';

function completion(content: unknown) {
  return {
    id: 'cmpl_test',
    object: 'chat.completion',
    created: 0,
    model: 'mistral-large-4',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
  };
}

function chunk(content: unknown, finish_reason: string | null = null) {
  return {
    id: 'cmpl_test',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'mistral-large-4',
    choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason }],
  };
}

function sse(events: unknown[], split = 0): Response {
  const body =
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
  const encoder = new TextEncoder();
  /** `split` cuts the body into fixed-size pieces so events straddle network chunks. */
  const pieces = split > 0 ? (body.match(new RegExp(`[\\s\\S]{1,${split}}`, 'g')) ?? []) : [body];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) {
        controller.enqueue(encoder.encode(piece));
      }
      controller.close();
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}

/** The production `mistral-direct` endpoint, resolved the way the agent provider path does. */
async function getClientOptions(streaming: boolean) {
  const appConfig = {
    endpoints: {
      custom: [
        {
          name: 'mistral-direct',
          apiKey: 'test-key',
          baseURL,
          dropParams: ['stop', 'user', 'frequency_penalty', 'presence_penalty'],
          models: { default: ['mistral-large-4'], fetch: false },
        },
      ],
    },
  } as unknown as AppConfig;
  const { getOptions } = getProviderConfig({ provider: 'mistral-direct', appConfig });
  const { llmConfig, configOptions } = await getOptions({
    runtime: { appConfig, user: { id: 'user-1' }, requestBody: {} },
    endpoint: 'mistral-direct',
    model_parameters: { model: 'mistral-large-4' },
    db: {},
  } as unknown as ProviderInitializeParams);
  return { ...llmConfig, streaming, configuration: configOptions } as never;
}

async function createModel(streaming: boolean) {
  return initializeModel({
    provider: Providers.OPENAI,
    clientOptions: await getClientOptions(streaming),
  });
}

async function stream(): Promise<AIMessageChunk[]> {
  const pieces: AIMessageChunk[] = [];
  for await (const piece of await (await createModel(true)).stream('Say ok.')) {
    pieces.push(piece);
  }
  return pieces;
}

async function collect(): Promise<AIMessageChunk> {
  const pieces = await stream();
  return pieces.reduce((merged, piece) => merged.concat(piece));
}

/** What the chat persists: the agents run's aggregated content parts. */
async function runAgent(streaming: boolean) {
  const clientOptions = await getClientOptions(streaming);
  const { contentParts, aggregateContent } = createContentAggregator();
  const aggregate: EventHandler = {
    handle: (event, data) => aggregateContent({ event, data } as never),
  };
  const run = await Run.create({
    runId: 'run_test',
    graphConfig: {
      type: 'standard',
      llmConfig: { ...(clientOptions as object), provider: Providers.OPENAI },
    } as never,
    customHandlers: {
      [GraphEvents.ON_RUN_STEP]: aggregate,
      [GraphEvents.ON_MESSAGE_DELTA]: aggregate,
      [GraphEvents.ON_REASONING_DELTA]: aggregate,
    },
    returnContent: true,
  });
  await run.processStream({ messages: [new HumanMessage('Say ok.')] }, {
    runId: 'run_test',
    streamMode: 'values',
    version: 'v2',
  } as never);
  return contentParts;
}

describe('OpenAI-compatible content parts', () => {
  let fetchSpy: jest.SpyInstance;

  afterEach(() => {
    fetchSpy?.mockRestore();
  });

  function respondWith(factory: () => Response) {
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => factory());
  }

  it('joins text parts and moves thinking to reasoning_content without streaming', async () => {
    respondWith(() => Response.json(completion(mistralContent)));

    const result = await (await createModel(false)).invoke('Say ok.');

    expect(result.content).toBe('ok');
    expect(result.additional_kwargs.reasoning_content).toBe('The user wants a short reply.');
  });

  it.each([0, 7])('does the same for streamed deltas (split %i)', async (split) => {
    respondWith(() =>
      sse(
        [
          chunk(''),
          chunk([thinkingPart]),
          chunk([{ type: 'text', text: 'o' }]),
          chunk([{ type: 'text', text: 'k' }], 'stop'),
        ],
        split,
      ),
    );

    const result = await collect();

    expect(result.content).toBe('ok');
    expect(result.additional_kwargs.reasoning_content).toBe('The user wants a short reply.');
  });

  it('splits a delta that carries thinking and text into reasoning, then text', async () => {
    respondWith(() => sse([chunk(''), chunk(mistralContent, 'stop')]));

    const pieces = (await stream()).filter(
      (piece) => piece.content !== '' || piece.additional_kwargs.reasoning_content != null,
    );

    expect(
      pieces.map((piece) => [piece.content, piece.additional_kwargs.reasoning_content]),
    ).toEqual([
      ['', 'The user wants a short reply.'],
      ['ok', undefined],
    ]);
  });

  /**
   * The chat persists the agents run's aggregated parts. Mistral's array must persist
   * exactly like the `reasoning_content` + string shape DeepSeek sends, which the fork
   * already renders as a reasoning block and an answer.
   */
  it.each([
    { streaming: true, mode: 'separate deltas' },
    { streaming: true, mode: 'one mixed delta' },
    { streaming: false, mode: 'one message' },
  ])('persists like DeepSeek-style reasoning ($mode)', async ({ streaming, mode }) => {
    const reasoning = 'The user wants a short reply.';
    respondWith(() => {
      if (!streaming) {
        return Response.json(completion(mistralContent));
      }
      if (mode === 'one mixed delta') {
        return sse([chunk(''), chunk(mistralContent, 'stop')]);
      }
      return sse([chunk(''), chunk([thinkingPart]), chunk([{ type: 'text', text: 'ok' }], 'stop')]);
    });
    const parts = (await runAgent(streaming)).filter(Boolean);

    respondWith(() => {
      if (!streaming) {
        const body = completion('ok');
        Object.assign(body.choices[0].message, { reasoning_content: reasoning });
        return Response.json(body);
      }
      const thinking = chunk('');
      Object.assign(thinking.choices[0].delta, { reasoning_content: reasoning });
      return sse([chunk(''), thinking, chunk('ok', 'stop')]);
    });
    const reference = (await runAgent(streaming)).filter(Boolean);

    expect(parts).toEqual(reference);
    expect(parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'think', think: reasoning }),
        expect.objectContaining({ type: 'text', text: 'ok' }),
      ]),
    );
    expect(parts).toHaveLength(2);
  });

  it('keeps arrays with parts it does not know, and other endpoints, as they were', async () => {
    const unknown = [{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }];
    respondWith(() => Response.json(completion(unknown)));
    const invoked = await (await createModel(false)).invoke('Say ok.');
    expect(invoked.content).toEqual(unknown);

    const fetch = jest.fn(async () => Response.json(completion(mistralContent)));
    const wrapped = withContentParts(fetch);
    const response = await wrapped(`${baseURL}/embeddings`);
    expect((await response.json()).choices[0].message.content).toEqual(mistralContent);
  });

  it('keeps the text when a streamed delta also carries a part it does not know', async () => {
    respondWith(() => {
      const response = sse([
        chunk(''),
        chunk([
          thinkingPart,
          { type: 'reference', reference_ids: [1] },
          { type: 'text', text: 'ok' },
        ]),
      ]);
      response.headers.set('content-type', 'Text/Event-Stream; charset=utf-8');
      return response;
    });

    const result = await collect();

    expect(result.content).toBe('ok');
    expect(result.additional_kwargs.reasoning_content).toBe('The user wants a short reply.');
  });

  it('keeps a CRLF event with other fields whole and fills an empty reasoning_content', async () => {
    const delta = { role: 'assistant', content: mistralContent, reasoning_content: '' };
    const event = { ...chunk(''), choices: [{ index: 0, delta, finish_reason: null }] };
    const fetch = jest.fn(
      async () =>
        new Response(`id: 1\r\nevent: chunk\r\ndata: ${JSON.stringify(event)}\r\n\r\n`, {
          headers: { 'content-type': 'text/event-stream' },
        }),
    );
    const response = await withContentParts(fetch)(`${baseURL}/chat/completions`);
    const events = (await response.text()).split('\n\n').filter(Boolean);

    expect(events).toHaveLength(2);
    for (const rewritten of events) {
      expect(rewritten.startsWith('id: 1\nevent: chunk\ndata: ')).toBe(true);
    }
    expect(JSON.parse(events[0].split('data: ')[1]).choices[0].delta).toMatchObject({
      content: '',
      reasoning_content: 'The user wants a short reply.',
    });
  });

  it('reads a stream labelled JSON as a stream, and JSON spread over data lines', async () => {
    const lines = JSON.stringify(chunk(mistralContent), null, 1)
      .split('\n')
      .map((line) => `data: ${line}`)
      .join('\n');
    const fetch = jest.fn(
      async () =>
        new Response(`${lines}\n\ndata: [DONE]\n\n`, {
          headers: { 'content-type': 'application/json' },
        }),
    );
    const response = await withContentParts(fetch)(`${baseURL}/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ model: 'mistral-large-4', stream: true }),
    });
    const events = (await response.text()).split('\n\n').filter(Boolean);

    expect(events.map((event) => event.startsWith('data: {') && !event.includes('\n'))).toEqual([
      true,
      true,
      false,
    ]);
    expect(JSON.parse(events[1].slice(6)).choices[0].delta.content).toBe('ok');
  });

  it('reads the stream flag of the request only at its top level', async () => {
    const fetch = jest.fn(async () => Response.json(completion(mistralContent)));
    const body = JSON.stringify({
      stream: false,
      tools: [{ function: { parameters: { default: { stream: true } } } }],
    });
    const response = await withContentParts(fetch)(`${baseURL}/chat/completions`, {
      method: 'POST',
      body,
    });
    expect((await response.json()).choices[0].message.content).toBe('ok');
  });

  it('cancels a JSON body whose read has started', async () => {
    const cancelUpstream = jest.fn();
    const upstream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"choices":'));
      },
      cancel: cancelUpstream,
    });
    const fetch = jest.fn(
      async () => new Response(upstream, { headers: { 'content-type': 'application/json' } }),
    );
    const response = await withContentParts(fetch)(`${baseURL}/chat/completions`);
    const reader = response.body!.getReader();
    const read = reader.read();

    await reader.cancel('stop');
    expect(cancelUpstream).toHaveBeenCalledWith('stop');
    await expect(read).resolves.toEqual({ done: true, value: undefined });
  });

  it('passes a bodiless status through', async () => {
    const upstream = {
      ok: true,
      status: 204,
      body: {},
      headers: new Headers({ 'content-type': 'application/json' }),
    } as unknown as Response;
    const response = await withContentParts(async () => upstream)(`${baseURL}/chat/completions`);
    expect(response).toBe(upstream);
  });

  it('leaves a JSON body unread until the client reads it', async () => {
    const upstream = Response.json(completion(mistralContent));
    const response = await withContentParts(async () => upstream)(`${baseURL}/chat/completions`);
    expect(upstream.bodyUsed).toBe(false);
    expect((await response.json()).choices[0].message.content).toBe('ok');
  });

  it('keeps an all-text message array, which the client already renders', async () => {
    const cited = [{ type: 'text', text: 'ok', annotations: [{ type: 'url_citation' }] }];
    const fetch = jest.fn(async () => Response.json(completion(cited)));
    const response = await withContentParts(fetch)(`${baseURL}/chat/completions`);
    expect((await response.json()).choices[0].message.content).toEqual(cited);
  });

  it.each(['\r\r', '\r\n\r\n'])('delivers each event as it arrives (separator %j)', async (end) => {
    const encoder = new TextEncoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const cancelUpstream = jest.fn();
    const upstream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
      cancel: cancelUpstream,
    });
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk([thinkingPart]))}${end}`));
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk('ok'))}${end}`));
    const fetch = jest.fn(
      async () => new Response(upstream, { headers: { 'content-type': 'text/event-stream' } }),
    );
    const response = await withContentParts(fetch)(`${baseURL}/chat/completions`);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();

    const first = decoder.decode((await reader.read()).value);
    expect(JSON.parse(first.trim().slice(5)).choices[0].delta).toMatchObject({
      content: '',
      reasoning_content: 'The user wants a short reply.',
    });
    expect(decoder.decode((await reader.read()).value)).toContain('"content":"ok"');

    /** The provider is now idle: cancelling must reach it without waiting for another event. */
    await reader.cancel('stop');
    expect(cancelUpstream).toHaveBeenCalledWith('stop');
  });

  it('cancels a node-fetch body while it is idle', async () => {
    const { PassThrough } = await import('stream');
    const body = new PassThrough();
    body.write(`data: ${JSON.stringify(chunk('ok'))}\n\n`);
    const fetch = jest.fn(
      async () =>
        ({
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: new Headers({ 'content-type': 'text/event-stream' }),
          body,
        }) as unknown as Response,
    );
    const response = await withContentParts(fetch)(`${baseURL}/chat/completions`);
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('"content":"ok"');

    await reader.cancel();
    expect(body.destroyed).toBe(true);
  });

  it('leaves string content untouched', async () => {
    respondWith(() => Response.json(completion('ok')));
    const invoked = await (await createModel(false)).invoke('Say ok.');
    expect(invoked.content).toBe('ok');
    expect(invoked.additional_kwargs.reasoning_content).toBeUndefined();

    respondWith(() => sse([chunk(''), chunk('o'), chunk('k', 'stop')]));
    const streamed = await collect();
    expect(streamed.content).toBe('ok');
    expect(streamed.additional_kwargs.reasoning_content).toBeUndefined();
  });
});
