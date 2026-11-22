import { concat } from '@langchain/core/utils/stream';
import { toolCallValues } from '@librechat/data-schemas';
import { ChatOpenAI } from '@librechat/agents/llm/openai';
import { ChatVertexAI } from '@librechat/agents/llm/vertexai';
import { CustomAnthropic } from '@librechat/agents/llm/anthropic';
import type { AIMessageChunk } from '@langchain/core/messages';
import type { HostedSearchContext } from './hosted';
import { extractSearchCost, withHostedSearchCost, extractHostedCitations } from './hosted';

const rates = toolCallValues;
const at = (context: Omit<HostedSearchContext, 'rates'>): HostedSearchContext => ({
  rates,
  ...context,
});

/** Runs the real chat model's `.stream()` and folds the chunks the way the
 *  on_chat_model_end output is built: each chunk's generationInfo merged into
 *  its response_metadata, then concatenated. Only the transport is stubbed. */
async function streamed(model: {
  stream: (input: string) => Promise<AsyncIterable<AIMessageChunk>>;
}): Promise<AIMessageChunk> {
  let aggregated: AIMessageChunk | undefined;
  for await (const chunk of await model.stream('hi')) {
    aggregated = aggregated ? concat(aggregated, chunk) : chunk;
  }
  if (!aggregated) {
    throw new Error('no chunks');
  }
  return aggregated;
}

describe('extractSearchCost — OpenRouter, Maritaca and OpenAI (unchanged paths)', () => {
  it('OpenRouter: the cost minus upstream inference cost, in credits', () => {
    const output = {
      response_metadata: {
        usage: {
          cost: 0.007047684,
          cost_details: { upstream_inference_cost: 0.000047684 },
          prompt_tokens: 2326,
        },
      },
    };
    expect(extractSearchCost(output, at({ provider: 'openai' }))).toBeCloseTo(7000, 6);
  });

  it('OpenRouter without a cost breakdown invents no charge', () => {
    const output = { response_metadata: { usage: { cost: 0.007, prompt_tokens: 10 } } };
    expect(extractSearchCost(output, at({ provider: 'openai' }))).toBe(0);
  });

  it('a negative delta is zero, never a credit', () => {
    const output = {
      response_metadata: {
        usage: { cost: 0.0001, cost_details: { upstream_inference_cost: 0.0002 } },
      },
    };
    expect(extractSearchCost(output, at({ provider: 'openai' }))).toBe(0);
  });

  it('Maritaca counters price with the maritaca table', () => {
    const output = {
      response_metadata: {
        usage: { tool_execution_details: { web_search_calls: 2, page_reads: 1 } },
      },
    };
    expect(extractSearchCost(output, at({ provider: 'openai' }))).toBe(
      2 * rates.maritaca.web_search_call + rates.maritaca.page_read,
    );
  });

  it('OpenAI Responses: one charge per web_search_call item', () => {
    const output = {
      response_metadata: {
        output: [
          { type: 'web_search_call', id: 'ws_1' },
          { type: 'message', id: 'msg_1' },
          { type: 'web_search_call', id: 'ws_2' },
        ],
      },
    };
    expect(extractSearchCost(output, at({ provider: 'openai', model: 'gpt-5' }))).toBe(20000);
  });

  it('a provider without a web_search_call rate falls back to the openai rate', () => {
    const output = { response_metadata: { output: [{ type: 'web_search_call' }] } };
    expect(extractSearchCost(output, at({ provider: 'desconhecido' }))).toBe(10000);
    expect(extractSearchCost(output, at({ provider: 'google' }))).toBe(10000);
  });

  it('no metadata or no known signal: zero', () => {
    expect(extractSearchCost(undefined, at({ provider: 'openai' }))).toBe(0);
    expect(extractSearchCost({}, at({ provider: 'openai' }))).toBe(0);
    expect(extractSearchCost({ response_metadata: { usage: { prompt_tokens: 5 } } }, at({}))).toBe(
      0,
    );
    expect(
      extractSearchCost({ response_metadata: { output: [{ type: 'message' }] } }, at({})),
    ).toBe(0);
  });
});

describe('extractSearchCost — hosted flat rate (Maritaca non-streaming)', () => {
  const content = [
    {
      type: 'text',
      text: 'Resposta com [fonte](https://exemplo.com/a)',
      annotations: [
        { type: 'citation', source: 'url_citation', url: 'https://exemplo.com/a', title: 'A' },
        { type: 'citation', source: 'url_citation', url: 'https://exemplo.com/a', title: 'dup' },
        { type: 'citation', source: 'file_citation', title: 'ignorar' },
      ],
    },
  ];

  it('extracts unique url citations and ignores the rest', () => {
    expect(extractHostedCitations(content)).toEqual([{ url: 'https://exemplo.com/a', title: 'A' }]);
  });

  it('bills one flat search when the hosted marker and citations are present', () => {
    expect(extractSearchCost({ content }, at({ provider: 'openai', hostedWebSearch: true }))).toBe(
      rates.maritaca.web_search_call,
    );
  });

  it('bills nothing without citations, or without the marker', () => {
    const plain = [{ type: 'text', text: 'sem anotações' }];
    expect(extractSearchCost({ content: plain }, at({ hostedWebSearch: true }))).toBe(0);
    expect(extractSearchCost({ content }, at({ hostedWebSearch: false }))).toBe(0);
  });

  it('an exact counter beats the flat rate', () => {
    const output = {
      content,
      response_metadata: {
        usage: { tool_execution_details: { web_search_calls: 2, page_reads: 3 } },
      },
    };
    expect(extractSearchCost(output, at({ hostedWebSearch: true }))).toBe(
      2 * rates.maritaca.web_search_call + 3 * rates.maritaca.page_read,
    );
  });
});

describe('extractSearchCost — Grok (xAI Responses API behind a custom endpoint)', () => {
  /** The fleet's endpoint is named "Grok", so the agent provider is `openai`. */
  const grok = at({ provider: 'openai', model: 'grok-4.3' });
  const response = {
    id: 'resp_1',
    object: 'response',
    created_at: 1,
    model: 'grok-4.3',
    status: 'completed',
    output: [
      { type: 'web_search_call', id: 'ws_1', status: 'completed', action: { type: 'search' } },
      { type: 'web_search_call', id: 'ws_2', status: 'completed', action: { type: 'open_page' } },
      { type: 'web_search_call', id: 'ws_3', status: 'failed', action: { type: 'open_page' } },
      {
        type: 'message',
        id: 'msg_1',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'Answer', annotations: [] }],
      },
    ],
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      total_tokens: 15,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
      server_side_tool_usage_details: { web_search_calls: 2, x_search_calls: 0 },
    },
  };
  const sse = [
    {
      type: 'response.created',
      response: { ...response, status: 'in_progress', output: [], usage: null },
    },
    ...response.output.slice(0, 3).map((item, i) => ({
      type: 'response.output_item.done',
      output_index: i,
      item,
    })),
    {
      type: 'response.output_text.delta',
      output_index: 3,
      content_index: 0,
      item_id: 'msg_1',
      delta: 'Answer',
    },
    { type: 'response.completed', response },
  ]
    .map(
      (event, i) =>
        `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number: i })}\n\n`,
    )
    .join('');

  const grokModel = (streaming: boolean) =>
    new ChatOpenAI({
      model: 'grok-4.3',
      apiKey: 'test',
      useResponsesApi: true,
      streaming,
      configuration: {
        baseURL: 'https://api.x.ai/v1',
        fetch: async (_url: unknown, init?: { body?: unknown }) => {
          const body = JSON.parse(String(init?.body));
          return body.stream
            ? new Response(sse, { headers: { 'content-type': 'text/event-stream' } })
            : new Response(JSON.stringify(response), {
                headers: { 'content-type': 'application/json' },
              });
        },
      },
    }).bindTools([{ type: 'web_search' }]);

  it('streaming: bills the successful-call counter at the xai rate', async () => {
    const message = await streamed(grokModel(true));
    expect(extractSearchCost(message, grok)).toBe(2 * 5000);
  });

  it('non-streaming: no usage survives, so it counts the items not marked failed', async () => {
    const message = await grokModel(false).invoke('hi');
    expect(message.response_metadata.usage).toBeUndefined();
    expect(extractSearchCost(message, grok)).toBe(2 * 5000);
  });

  it('non-streaming: a call still in progress is not billed', () => {
    const output = {
      response_metadata: {
        output: [
          { type: 'web_search_call', status: 'completed' },
          { type: 'web_search_call', status: 'in_progress' },
        ],
      },
    };
    expect(extractSearchCost(output, grok)).toBe(5000);
  });

  it('an OpenAI fallback behind a Grok primary is billed at the openai rate', () => {
    const output = { response_metadata: { output: [{ type: 'web_search_call' }] } };
    expect(extractSearchCost(output, at({ provider: 'openai', model: 'gpt-5' }))).toBe(10000);
  });

  it('a Grok fallback behind another primary is billed at the xai rate', () => {
    const output = { response_metadata: { output: [{ type: 'web_search_call' }] } };
    expect(extractSearchCost(output, at({ provider: 'openai', model: 'grok-4-20' }))).toBe(5000);
  });

  it('the xai provider tag applies the xAI rules', () => {
    const output = {
      response_metadata: {
        output: [
          { type: 'web_search_call', status: 'completed' },
          { type: 'web_search_call', status: 'failed' },
        ],
      },
    };
    expect(extractSearchCost(output, at({ provider: 'xai' }))).toBe(5000);
  });
});

describe('extractSearchCost — Anthropic web search', () => {
  const anthropic = at({ provider: 'anthropic', model: 'claude-haiku-4-5' });
  const events = [
    {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-haiku-4-5',
        content: [],
        stop_reason: null,
        usage: { input_tokens: 10, output_tokens: 1, server_tool_use: { web_search_requests: 0 } },
      },
    },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: {} },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '{"query":"q"}' },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'content_block_start',
      index: 1,
      content_block: {
        type: 'web_search_tool_result',
        tool_use_id: 'srvtoolu_1',
        content: [
          { type: 'web_search_result', url: 'https://a', title: 'A', encrypted_content: 'e' },
        ],
      },
    },
    { type: 'content_block_stop', index: 1 },
    {
      type: 'content_block_start',
      index: 2,
      content_block: { type: 'server_tool_use', id: 'srvtoolu_2', name: 'web_search', input: {} },
    },
    { type: 'content_block_stop', index: 2 },
    {
      type: 'content_block_start',
      index: 3,
      content_block: {
        type: 'web_search_tool_result',
        tool_use_id: 'srvtoolu_2',
        content: { type: 'web_search_tool_result_error', error_code: 'unavailable' },
      },
    },
    { type: 'content_block_stop', index: 3 },
    { type: 'content_block_start', index: 4, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 4, delta: { type: 'text_delta', text: 'Answer' } },
    { type: 'content_block_stop', index: 4 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn' },
      usage: { output_tokens: 20, server_tool_use: { web_search_requests: 1 } },
    },
    { type: 'message_stop' },
  ];

  it('streaming: the counter is lost, the successful result blocks are billed', async () => {
    const model = new CustomAnthropic({
      model: 'claude-haiku-4-5',
      apiKey: 'test',
      streaming: true,
    });
    Object.assign(model, {
      createStreamWithRetry: async () =>
        (async function* () {
          yield* events;
        })(),
    });
    const message = await streamed(
      model.bindTools([{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }]),
    );
    /* What makes a usage-only reader bill zero here. */
    expect(message.response_metadata.usage).toEqual({
      server_tool_use: { web_search_requests: 0 },
    });
    expect(extractSearchCost(message, anthropic)).toBe(10000);
  });

  it('non-streaming: bills usage.server_tool_use.web_search_requests', async () => {
    const model = new CustomAnthropic({
      model: 'claude-haiku-4-5',
      apiKey: 'test',
      streaming: false,
    });
    Object.assign(model, {
      completionWithRetry: async () => ({
        id: 'msg_2',
        type: 'message',
        role: 'assistant',
        model: 'claude-haiku-4-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'ok' }],
        usage: { input_tokens: 3, output_tokens: 2, server_tool_use: { web_search_requests: 2 } },
      }),
    });
    const message = await model.invoke('hi');
    expect(extractSearchCost(message, anthropic)).toBe(2 * 10000);
  });

  it('Claude served under another provider tag is billed the same', () => {
    const output = {
      content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result' }] }],
    };
    expect(
      extractSearchCost(output, at({ provider: 'vertexai', model: 'claude-sonnet-4-6' })),
    ).toBe(10000);
  });

  it('no search, no charge', () => {
    const output = {
      content: [{ type: 'text', text: 'ok' }],
      response_metadata: { usage: { server_tool_use: { web_search_requests: 0 } } },
    };
    expect(extractSearchCost(output, anthropic)).toBe(0);
  });
});

describe('extractSearchCost — Google grounding (Gemini on Vertex AI)', () => {
  const grounded = {
    webSearchQueries: ['q1', 'q2'],
    groundingChunks: [{ web: { uri: 'https://a', title: 'A' } }],
  };

  /** Two chunks so the merge across the stream is part of what is tested. */
  const vertexStream = (model: string, finalGrounding: Record<string, unknown> | undefined) => {
    const chunks = [
      { candidates: [{ content: { role: 'model', parts: [{ text: 'Hello ' }] } }] },
      {
        candidates: [
          {
            content: { role: 'model', parts: [{ text: 'world' }] },
            finishReason: 'STOP',
            ...(finalGrounding ? { groundingMetadata: finalGrounding } : {}),
          },
        ],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, totalTokenCount: 8 },
      },
    ];
    const chat = new ChatVertexAI({
      model,
      location: 'global',
      streaming: true,
      authOptions: { credentials: { client_email: 'a@b.c', private_key: 'x' }, projectId: 'p' },
    });
    let next = 0;
    /* The transport is the one stub: the connection is protected on the class. */
    const { streamedConnection } = chat as unknown as { streamedConnection: object };
    Object.assign(streamedConnection, {
      request: async () => ({
        data: {
          get streamDone() {
            return next >= chunks.length;
          },
          nextChunk: async () => chunks[next++],
        },
      }),
    });
    return chat;
  };

  it('Gemini 3+ streaming: one charge per grounding query', async () => {
    const message = await streamed(vertexStream('gemini-3.7-flash', grounded));
    expect(message.response_metadata.grounding_metadata).toBeDefined();
    const cost = extractSearchCost(
      message,
      at({ provider: 'vertexai', model: 'gemini-3.7-flash' }),
    );
    expect(cost).toBe(2 * 14000);
  });

  it('Gemini 2.5 streaming: one charge per grounded prompt, however many queries', async () => {
    const message = await streamed(vertexStream('gemini-2.5-pro', grounded));
    const cost = extractSearchCost(message, at({ provider: 'vertexai', model: 'gemini-2.5-pro' }));
    expect(cost).toBe(35000);
  });

  it('no grounding, no charge', async () => {
    const message = await streamed(vertexStream('gemini-3.7-flash', undefined));
    expect(
      extractSearchCost(message, at({ provider: 'vertexai', model: 'gemini-3.7-flash' })),
    ).toBe(0);
  });

  it('Gemini 3+ bills every query it ran, sources or not', () => {
    const output = {
      response_metadata: { grounding_metadata: { webSearchQueries: ['q1'], groundingChunks: [] } },
    };
    expect(extractSearchCost(output, at({ provider: 'vertexai', model: 'gemini-3.7-flash' }))).toBe(
      14000,
    );
  });

  it('Gemini 2.x bills nothing when the prompt returned no web source', () => {
    const output = {
      response_metadata: { grounding_metadata: { webSearchQueries: ['q1'], groundingChunks: [] } },
    };
    expect(extractSearchCost(output, at({ provider: 'vertexai', model: 'gemini-2.5-flash' }))).toBe(
      0,
    );
  });

  it('queries repeated by a chunk merge count once', () => {
    const output = {
      response_metadata: {
        grounding_metadata: { ...grounded, webSearchQueries: ['q1', 'q2', 'q1', 'q2'] },
      },
    };
    expect(extractSearchCost(output, at({ provider: 'vertexai', model: 'gemini-3.8-flash' }))).toBe(
      2 * 14000,
    );
  });

  it('URL Context alone (fetched pages, no search query) is not billed', () => {
    const output = {
      response_metadata: { grounding_metadata: { groundingChunks: grounded.groundingChunks } },
    };
    expect(extractSearchCost(output, at({ provider: 'vertexai', model: 'gemini-3.7-flash' }))).toBe(
      0,
    );
    expect(extractSearchCost(output, at({ provider: 'vertexai', model: 'gemini-2.5-pro' }))).toBe(
      0,
    );
  });

  it('the Gemini API client shape (additional_kwargs) bills the same', () => {
    const output = { additional_kwargs: { groundingMetadata: grounded } };
    expect(
      extractSearchCost(output, at({ provider: 'google', model: 'gemini-3-flash-preview' })),
    ).toBe(2 * 14000);
  });

  it('an unparseable model id bills per query', () => {
    const output = { response_metadata: { groundingMetadata: grounded } };
    expect(extractSearchCost(output, at({ provider: 'vertexai' }))).toBe(2 * 14000);
  });
});

describe('withHostedSearchCost', () => {
  const searched = {
    content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result' }] }],
  };

  it('tags the usage row of a call that searched, from its served provider and model', () => {
    const usage = { input_tokens: 1, provider: 'anthropic', model: 'claude-haiku-4-5' };
    expect(withHostedSearchCost(usage, searched, null, rates)).toBe(usage);
    expect(usage).toMatchObject({ search_cost: 10000 });
  });

  it('leaves a row without a search untouched', () => {
    const usage = { input_tokens: 1, provider: 'openai', model: 'gpt-5' };
    withHostedSearchCost(usage, { content: 'ok' }, { clientOptions: {} }, rates);
    expect(usage).not.toHaveProperty('search_cost');
  });

  it('reads the hosted-search flag from the agent client options', () => {
    const usage = { provider: 'openai', model: 'sabia-4' };
    const content = [
      { type: 'text', annotations: [{ source: 'url_citation', url: 'https://exemplo.com' }] },
    ];
    withHostedSearchCost(
      usage,
      { content },
      { clientOptions: { _lc_hosted_web_search: true } },
      rates,
    );
    expect(usage).toMatchObject({ search_cost: rates.maritaca.web_search_call });
  });
});
