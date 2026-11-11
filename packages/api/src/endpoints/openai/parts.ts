import type { OpenAIConfiguration } from '~/types';
import { mediaTypeEssence } from '~/utils/headers';

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type Payload = Record<string, unknown>;
type Upstream = {
  pieces: AsyncIterable<Uint8Array | string>;
  cancel: (reason?: unknown) => Promise<void>;
};

/**
 * A blank line in any of the SSE line endings. A bare CR is one not followed by LF, so a
 * CRLF inside an event is one line break, not two. A CR at the end of a read whose LF has
 * not arrived still ends a line, so the match is never early; the stray LF it can leave
 * starts the next event as an empty line, which SSE readers skip.
 */
const EVENT_BOUNDARY = /(?:\r\n|\n|\r(?!\n))(?:\r\n|\n|\r(?!\n))/g;
const LINE_BREAK = /\r\n|\n|\r/;
/** Cheap pre-filter: only events whose JSON has an array-valued `content` are parsed. */
const ARRAY_CONTENT = /"content"\s*:\s*\[/;

function isRecord(value: unknown): value is Payload {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Text of `{ type: 'text', text }` parts; anything else in the list is skipped. */
function partsText(parts: unknown[]): string {
  let text = '';
  for (const part of parts) {
    if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') {
      text += part.text;
    }
  }
  return text;
}

/**
 * Flattens a chat-completions `content` array into the string shape the OpenAI client
 * expects: `text` parts become the text and `thinking` parts (a string or, on Mistral, a
 * list of text parts) the reasoning. Parts of other types (citations, images) are skipped:
 * the client cannot render them in either shape, and keeping the array would lose the text.
 */
function flattenContentParts(content: unknown[]): {
  text: string;
  reasoning: string;
  thinking: boolean;
} {
  let text = '';
  let reasoning = '';
  let thinking = false;
  for (const part of content) {
    if (!isRecord(part)) {
      continue;
    }
    if (part.type === 'text' && typeof part.text === 'string') {
      text += part.text;
    } else if (part.type === 'thinking') {
      thinking = true;
      if (typeof part.thinking === 'string') {
        reasoning += part.thinking;
      } else if (Array.isArray(part.thinking)) {
        reasoning += partsText(part.thinking);
      }
    }
  }
  return { text, reasoning, thinking };
}

/**
 * Rewrites an array `content` on a `message` or `delta` in place: text parts become the
 * string content and thinking parts become `reasoning_content`, the field the client
 * already reads for DeepSeek-style reasoning. A provider-sent `reasoning_content` wins.
 * A `message` without thinking is left alone: the client already renders an all-text array
 * with its per-part fields; a streamed delta in array form is dropped by the client, so it
 * is always flattened.
 */
function normalizeContent(target: Payload, streamed: boolean): boolean {
  if (!Array.isArray(target.content)) {
    return false;
  }
  const flat = flattenContentParts(target.content);
  if (!streamed && !flat.thinking) {
    return false;
  }
  target.content = flat.text;
  if (flat.reasoning && !target.reasoning_content) {
    target.reasoning_content = flat.reasoning;
  }
  return true;
}

/** Normalizes every choice of a completion or chunk in place; true when anything changed. */
function normalizeCompletion(payload: unknown): boolean {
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
  if (!event.includes('"content"')) {
    return event + separator;
  }
  const lines = event.split(LINE_BREAK);
  const fields = lines.filter((line) => !line.startsWith('data:'));
  /** SSE joins the data lines of one event with LF; a gateway may spread the JSON over several. */
  const data = lines
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(line.startsWith('data: ') ? 6 : 5))
    .join('\n');
  if (!ARRAY_CONTENT.test(data)) {
    return event + separator;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(data);
  } catch {
    return event + separator;
  }
  if (!normalizeCompletion(payload)) {
    return event + separator;
  }
  return splitChunk(payload as Payload)
    .map((chunk) => [...fields, `data: ${JSON.stringify(chunk)}`].join('\n') + '\n\n')
    .join('');
}

function isWebStream(body: unknown): body is ReadableStream<Uint8Array> {
  return typeof (body as ReadableStream | null)?.getReader === 'function';
}

/** node-fetch (`directEndpoint`) answers with a Node `Readable`, not a web stream. */
function isNodeStream(
  body: unknown,
): body is AsyncIterable<Uint8Array | string> & { destroy: () => void } {
  const candidate = body as { destroy?: unknown; [Symbol.asyncIterator]?: unknown } | null;
  return (
    typeof candidate?.destroy === 'function' &&
    typeof candidate[Symbol.asyncIterator] === 'function'
  );
}

/**
 * Reads the upstream body through a handle that can be cancelled while a read is pending:
 * closing an async generator waits for its pending `next()`, so cancelling through the
 * generator would hang until the provider sent another event.
 */
function openBody(body: unknown): Upstream | undefined {
  if (isWebStream(body)) {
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
  if (isNodeStream(body)) {
    return { pieces: body, cancel: async () => body.destroy() };
  }
  return undefined;
}

/** Yields, per upstream read, the complete events it finished, so reads stay batched. */
async function* normalizeEvents(
  pieces: AsyncIterable<Uint8Array | string>,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const piece of pieces) {
    /** A boundary is at most four characters, so only the old tail can start a new one. */
    EVENT_BOUNDARY.lastIndex = Math.max(0, buffer.length - 3);
    buffer += typeof piece === 'string' ? piece : decoder.decode(piece, { stream: true });
    let output = '';
    let start = 0;
    for (let match = EVENT_BOUNDARY.exec(buffer); match; match = EVENT_BOUNDARY.exec(buffer)) {
      output += normalizeEvent(buffer.slice(start, match.index), match[0]);
      start = match.index + match[0].length;
    }
    buffer = buffer.slice(start);
    if (output) {
      yield output;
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

/** Statuses whose `Response` cannot carry a body; node-fetch still hands one over. */
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/** Only the top-level flag counts: a tool schema may carry its own `"stream": true`. */
function isStreamRequest(init: RequestInit | undefined): boolean {
  if (typeof init?.body !== 'string' || !init.body.includes('"stream"')) {
    return false;
  }
  try {
    const body: unknown = JSON.parse(init.body);
    return isRecord(body) && body.stream === true;
  } catch {
    return false;
  }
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
    if (
      !response.ok ||
      response.body == null ||
      NULL_BODY_STATUSES.has(response.status) ||
      !isChatCompletions(input)
    ) {
      return response;
    }
    const contentType = mediaTypeEssence(response.headers.get('content-type'));
    const responseInit = {
      status: response.status,
      statusText: response.statusText,
      headers: rewrittenHeaders(response.headers),
    };
    /** The client reads a streamed request as SSE whatever the response is labelled. */
    if (contentType === 'text/event-stream' || isStreamRequest(init)) {
      const upstream = openBody(response.body);
      if (!upstream) {
        return response;
      }
      const encoder = new TextEncoder();
      const events = normalizeEvents(upstream.pieces);
      let cancelled = false;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const next = await events.next();
          /** A read that settles after `cancel` has nowhere to go. */
          if (cancelled) {
            return;
          }
          if (next.done) {
            controller.close();
            return;
          }
          controller.enqueue(encoder.encode(next.value));
        },
        async cancel(reason) {
          cancelled = true;
          /** Cancelling the source settles a pending read, which lets the generator close. */
          await upstream.cancel(reason);
          await events.return(undefined).catch(() => undefined);
        },
      });
      return new Response(body, responseInit);
    }
    if (!contentType.includes('application/json') && !contentType.endsWith('+json')) {
      return response;
    }
    const upstream = openBody(response.body);
    if (!upstream) {
      return response;
    }
    let cancelled = false;
    /** Read lazily, when the client reads: the body stays outside the client's fetch timeout. */
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          const decoder = new TextDecoder();
          let text = '';
          for await (const piece of upstream.pieces) {
            text += typeof piece === 'string' ? piece : decoder.decode(piece, { stream: true });
          }
          if (cancelled) {
            return;
          }
          controller.enqueue(new TextEncoder().encode(normalizeJson(text + decoder.decode())));
          controller.close();
        },
        async cancel(reason) {
          cancelled = true;
          await upstream.cancel(reason);
        },
      },
      /** No high-water mark: nothing is read before the client asks. */
      { highWaterMark: 0 },
    );
    return new Response(body, responseInit);
  };
}

function normalizeJson(text: string): string {
  if (!ARRAY_CONTENT.test(text)) {
    return text;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return text;
  }
  return normalizeCompletion(payload) ? JSON.stringify(payload) : text;
}

/** Client `configuration` whose fetch reads content-part arrays; see `withContentParts`. */
export function withContentPartsConfig(
  configuration: OpenAIConfiguration,
): NonNullable<OpenAIConfiguration> {
  return { ...configuration, fetch: withContentParts(configuration?.fetch) };
}
