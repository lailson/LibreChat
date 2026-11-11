type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type Payload = Record<string, unknown>;
/** A web `ReadableStream` (global fetch) or a Node `Readable` (node-fetch, `directEndpoint`). */
type UpstreamBody =
  | { getReader: () => ReadableStreamDefaultReader<Uint8Array> }
  | (AsyncIterable<Uint8Array | string> & { destroy: () => void });

/**
 * A blank line in any of the SSE line endings. A CR that may be the first half of a CRLF
 * split across reads still ends a line, so the match is never early; the stray LF it can
 * leave starts the next event as an empty line, which SSE readers skip.
 */
const EVENT_BOUNDARY = /(?:\r\n|\n|\r)(?:\r\n|\n|\r)/;
const LINE_BREAK = /\r\n|\n|\r/;
/** Cheap pre-filter: only events whose JSON has an array-valued `content` are parsed. */
const ARRAY_CONTENT = /"content"\s*:\s*\[/;

function isRecord(value: unknown): value is Payload {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A `thinking` value is a string or, on Mistral, a list of `{ type: 'text', text }` parts. */
function thinkingText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (!Array.isArray(value)) {
    return undefined;
  }
  let text = '';
  for (const part of value) {
    if (!isRecord(part) || part.type !== 'text' || typeof part.text !== 'string') {
      return undefined;
    }
    text += part.text;
  }
  return text;
}

/**
 * Flattens a chat-completions `content` array of `text` and `thinking` parts into the
 * string shape the OpenAI client expects. Returns `undefined` when any part is of
 * another type, so content this module does not understand reaches the client as before.
 */
export function flattenContentParts(
  content: unknown[],
): { text: string; reasoning: string; thinking: boolean } | undefined {
  let text = '';
  let reasoning = '';
  let thinking = false;
  for (const part of content) {
    if (!isRecord(part)) {
      return undefined;
    }
    if (part.type === 'text' && typeof part.text === 'string') {
      text += part.text;
      continue;
    }
    const partReasoning = part.type === 'thinking' ? thinkingText(part.thinking) : undefined;
    if (partReasoning === undefined) {
      return undefined;
    }
    reasoning += partReasoning;
    thinking = true;
  }
  return { text, reasoning, thinking };
}

/**
 * Rewrites an array `content` on a `message` or `delta` in place: text parts become the
 * string content and thinking parts become `reasoning_content`, the field the client
 * already reads for DeepSeek-style reasoning. A provider-sent `reasoning_content` wins.
 * An all-text `message` is left alone: the client already renders it, with any per-part
 * fields; a streamed delta in array form is dropped by the client, so it is always flattened.
 */
function normalizeContent(target: Payload, streamed: boolean): boolean {
  if (!Array.isArray(target.content)) {
    return false;
  }
  const flat = flattenContentParts(target.content);
  if (!flat || (!streamed && !flat.thinking)) {
    return false;
  }
  target.content = flat.text;
  if (flat.reasoning && target.reasoning_content == null) {
    target.reasoning_content = flat.reasoning;
  }
  return true;
}

/** Normalizes every choice of a completion or chunk in place; true when anything changed. */
export function normalizeCompletion(payload: unknown): boolean {
  if (!isRecord(payload) || !Array.isArray(payload.choices)) {
    return false;
  }
  let changed = false;
  for (const choice of payload.choices) {
    if (!isRecord(choice)) {
      continue;
    }
    for (const key of ['message', 'delta']) {
      const target = choice[key];
      if (isRecord(target) && normalizeContent(target, key === 'delta')) {
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * A streamed delta that carries reasoning and text at once is split into a reasoning-only
 * chunk followed by the text chunk: the agents stream handler decides between reasoning and
 * text per chunk, and drops the reasoning of a chunk that also has text.
 */
function splitChunk(payload: Payload): Payload[] {
  const choices = payload.choices as unknown[];
  const choice = choices.length === 1 && isRecord(choices[0]) ? choices[0] : undefined;
  const delta = choice && isRecord(choice.delta) ? choice.delta : undefined;
  if (!choice || !delta || delta.content === '' || typeof delta.reasoning_content !== 'string') {
    return [payload];
  }
  const { reasoning_content, ...rest } = delta;
  const reasoningDelta: Payload = { content: '', reasoning_content };
  if (delta.role != null) {
    reasoningDelta.role = delta.role;
  }
  const head = { ...payload };
  delete head.usage;
  return [
    { ...head, choices: [{ ...choice, delta: reasoningDelta, finish_reason: null }] },
    { ...payload, choices: [{ ...choice, delta: rest }] },
  ];
}

/** Rewrites one SSE event; events without array content pass through byte for byte. */
function normalizeEvent(event: string, separator: string): string {
  if (!ARRAY_CONTENT.test(event)) {
    return event + separator;
  }
  const lines = event.split(LINE_BREAK);
  const dataIndex = lines.findIndex((line) => line.startsWith('data:'));
  if (dataIndex === -1 || lines.filter((line) => line.startsWith('data:')).length > 1) {
    return event + separator;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(lines[dataIndex].slice(5));
  } catch {
    return event + separator;
  }
  if (!normalizeCompletion(payload)) {
    return event + separator;
  }
  return splitChunk(payload as Payload)
    .map((chunk) => {
      const rewritten = [...lines];
      rewritten[dataIndex] = `data: ${JSON.stringify(chunk)}`;
      return rewritten.join('\n') + '\n\n';
    })
    .join('');
}

/**
 * Reads the upstream body through a handle that can be cancelled while a read is pending:
 * closing an async generator waits for its pending `next()`, so cancelling through the
 * generator would hang until the provider sent another event.
 */
function openBody(body: UpstreamBody): {
  pieces: AsyncIterable<Uint8Array | string>;
  cancel: (reason?: unknown) => Promise<void>;
} {
  if ('getReader' in body) {
    const reader = body.getReader();
    return {
      pieces: {
        async *[Symbol.asyncIterator]() {
          for (let read = await reader.read(); !read.done; read = await reader.read()) {
            yield read.value;
          }
        },
      },
      cancel: (reason) => reader.cancel(reason),
    };
  }
  return {
    pieces: body,
    cancel: async () => body.destroy(),
  };
}

async function* normalizeEvents(body: AsyncIterable<Uint8Array | string>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const piece of body) {
    buffer += typeof piece === 'string' ? piece : decoder.decode(piece, { stream: true });
    let match = EVENT_BOUNDARY.exec(buffer);
    while (match) {
      yield normalizeEvent(buffer.slice(0, match.index), match[0]);
      buffer = buffer.slice(match.index + match[0].length);
      match = EVENT_BOUNDARY.exec(buffer);
    }
  }
  buffer += decoder.decode();
  if (buffer) {
    yield normalizeEvent(buffer, '');
  }
}

/** Response headers that no longer describe a rewritten body. */
function rewrittenHeaders(headers: Headers): Headers {
  const result = new Headers(headers);
  result.delete('content-length');
  result.delete('content-encoding');
  return result;
}

function isChatCompletions(input: string | URL | Request): boolean {
  const url = input instanceof Request ? input.url : input;
  try {
    return new URL(url).pathname.replace(/\/+$/, '').endsWith('/chat/completions');
  } catch {
    return false;
  }
}

/**
 * Wraps the OpenAI client's fetch so chat-completions responses whose `content` is an
 * array of parts (Mistral reasoning models: `thinking` + `text`) reach the client as a
 * string plus `reasoning_content`. The client otherwise drops non-string streamed deltas
 * and passes the array through unstreamed, and the reply ends up empty. String content,
 * other endpoints and error responses are not touched.
 */
export function withContentParts(fetch: Fetch | undefined): Fetch {
  return async (input, init) => {
    const response = await (fetch ?? globalThis.fetch)(input, init);
    if (!response.ok || response.body == null || !isChatCompletions(input)) {
      return response;
    }
    const contentType = response.headers.get('content-type') ?? '';
    const responseInit = {
      status: response.status,
      statusText: response.statusText,
      headers: rewrittenHeaders(response.headers),
    };
    if (contentType.includes('text/event-stream')) {
      const encoder = new TextEncoder();
      const upstream = openBody(response.body as unknown as UpstreamBody);
      const events = normalizeEvents(upstream.pieces);
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const next = await events.next();
          if (next.done) {
            controller.close();
            return;
          }
          controller.enqueue(encoder.encode(next.value));
        },
        async cancel(reason) {
          /** Cancelling the source settles a pending read, which lets the generator close. */
          await upstream.cancel(reason);
          await events.return(undefined).catch(() => undefined);
        },
      });
      return new Response(body, responseInit);
    }
    if (!contentType.includes('application/json')) {
      return response;
    }
    const text = await response.text();
    if (!ARRAY_CONTENT.test(text)) {
      return new Response(text, responseInit);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return new Response(text, responseInit);
    }
    return new Response(
      normalizeCompletion(payload) ? JSON.stringify(payload) : text,
      responseInit,
    );
  };
}
