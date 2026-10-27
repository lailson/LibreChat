import type { ProviderEventPhase, ProviderEventEmitter } from './types';
import { getSafeErrorMetadata, readProperty } from '../utils/errors';
import { createEventEmitter } from './emit';

/** 429 rate limit, plus the "overloaded" statuses providers send for the same condition. */
const RATE_LIMIT_STATUSES: ReadonlySet<number> = new Set([429, 503, 529]);

export interface RateLimitReporterContext {
  events: ProviderEventEmitter;
  provider?: string;
  model?: string;
  phase: ProviderEventPhase;
  /** A string or an ObjectId-like value; only its string form is hashed. */
  userId?: string | { toString(): string };
}

function read(value: unknown, property: string): unknown {
  if (value == null || (typeof value !== 'object' && typeof value !== 'function')) {
    return undefined;
  }
  return readProperty(value, property);
}

/** Reads one header from a fetch `Headers` or a plain record (any casing), as SDKs expose either. */
function readHeader(headers: unknown, name: string): string | undefined {
  if (headers == null || typeof headers !== 'object') {
    return undefined;
  }
  const get = read(headers, 'get');
  if (typeof get === 'function') {
    try {
      const value: unknown = get.call(headers, name);
      return typeof value === 'string' ? value : undefined;
    } catch {
      return undefined;
    }
  }
  let keys: string[];
  try {
    keys = Object.keys(headers);
  } catch {
    return undefined;
  }
  const key = keys.find((candidate) => candidate.toLowerCase() === name);
  const value = key == null ? undefined : read(headers, key);
  return typeof value === 'string' ? value : undefined;
}

/** `Retry-After` as seconds: delta-seconds or an HTTP date (RFC 9110 §10.2.3), else null. */
export function parseRetryAfterSeconds(
  value: string | undefined,
  now: number = Date.now(),
): number | null {
  const trimmed = value?.trim();
  if (!trimmed) {
    return null;
  }
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  /** An HTTP date always names its weekday and month; without that, `Date.parse` reads `-3` as a year. */
  const date = /[a-z]/i.test(trimmed) ? Date.parse(trimmed) : Number.NaN;
  if (Number.isNaN(date)) {
    return null;
  }
  return Math.max(0, Math.ceil((date - now) / 1000));
}

function readErrorHeader(error: unknown, name: string): string | undefined {
  return (
    readHeader(read(error, 'headers'), name) ??
    readHeader(read(read(error, 'response'), 'headers'), name)
  );
}

/**
 * `Retry-After`, then OpenAI's `retry-after-ms`, then the `retryAfterMs` number
 * `@langchain/core`'s AsyncCaller stamps on the error when it classified the 429.
 */
function getRetryAfterSeconds(error: unknown): number | null {
  const header = parseRetryAfterSeconds(readErrorHeader(error, 'retry-after'));
  if (header != null) {
    return header;
  }
  const headerMs = readErrorHeader(error, 'retry-after-ms')?.trim();
  if (headerMs != null && /^\d+(\.\d+)?$/.test(headerMs)) {
    return Number(headerMs) / 1000;
  }
  const stampedMs = read(error, 'retryAfterMs');
  return typeof stampedMs === 'number' && Number.isFinite(stampedMs) && stampedMs >= 0
    ? stampedMs / 1000
    : null;
}

/**
 * An exhausted quota answers 429 too, but waiting does not clear it. `@langchain/core`'s
 * AsyncCaller marks it `rateLimitType: 'stop'`; OpenAI also names it by `code`, on the
 * error or on its parsed body. The message is never read: it can echo the prompt.
 */
function isQuotaExhausted(error: unknown): boolean {
  return (
    read(error, 'rateLimitType') === 'stop' ||
    read(error, 'code') === 'insufficient_quota' ||
    read(read(error, 'error'), 'code') === 'insufficient_quota'
  );
}

/**
 * Returns the callback a terminal-run observer invokes with the upstream model
 * error. It reads only the status, the `Retry-After` header and the SDK's own
 * classification fields: the message and the body can echo the prompt.
 */
export function createRateLimitReporter({
  events,
  provider,
  model,
  phase,
  userId,
}: RateLimitReporterContext): (error: unknown) => void {
  return (error) => {
    const { status } = getSafeErrorMetadata(error);
    if (status == null || !RATE_LIMIT_STATUSES.has(status) || isQuotaExhausted(error)) {
      return;
    }
    events.emit({
      event: 'provider_rate_limited',
      provider: provider ?? 'unknown',
      model: model ?? 'unknown',
      code: status,
      retry_after_s: getRetryAfterSeconds(error),
      phase,
      userId: userId == null ? undefined : String(userId),
    });
  };
}

export interface AgentRateLimitReporterOptions {
  config?: { observability?: { events?: { enabled?: boolean } } };
  agent?: {
    /** The configured endpoint name; `provider` is rewritten to the backing client's. */
    endpoint?: string;
    provider?: string;
    model?: string;
    model_parameters?: { model?: unknown };
  };
  phase: ProviderEventPhase;
  userId?: string | { toString(): string };
  salt?: string;
  output: { write: (line: string) => unknown };
  logger?: { debug: (message: string) => void };
}

/**
 * The reporter for one agent run, or `undefined` while events are disabled (the
 * default), so a disabled deployment builds nothing per request.
 */
export function createAgentRateLimitReporter({
  config,
  agent,
  phase,
  userId,
  salt,
  output,
  logger,
}: AgentRateLimitReporterOptions): ((error: unknown) => void) | undefined {
  if (config?.observability?.events?.enabled !== true) {
    return undefined;
  }
  const parametersModel = agent?.model_parameters?.model;
  return createRateLimitReporter({
    events: createEventEmitter({
      enabled: true,
      write: (line) => output.write(line),
      salt,
      logger,
    }),
    provider: agent?.endpoint ?? agent?.provider,
    model: typeof parametersModel === 'string' ? parametersModel : agent?.model,
    phase,
    userId,
  });
}
