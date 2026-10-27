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

const DECIMAL = /^\d+(\.\d+)?$/;

/** A non-negative decimal string as a number, else null. */
function parseDecimal(value: string | undefined): number | null {
  const trimmed = value?.trim();
  return trimmed != null && DECIMAL.test(trimmed) ? Number(trimmed) : null;
}

/** Reads one header from a fetch `Headers` or a plain record (any casing), as SDKs expose either. */
function readHeader(headers: unknown, name: string): string | undefined {
  if (headers == null || typeof headers !== 'object') {
    return undefined;
  }
  const get = readProperty(headers, 'get');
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
  const value = key == null ? undefined : readProperty(headers, key);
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
  const seconds = parseDecimal(trimmed);
  if (seconds != null) {
    return seconds;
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
    readHeader(readProperty(error, 'headers'), name) ??
    readHeader(readProperty(readProperty(error, 'response'), 'headers'), name)
  );
}

/**
 * `Retry-After`, then OpenAI's `retry-after-ms`. Headers only: the `retryAfterMs` the
 * AsyncCaller stamps can be parsed from the message ("try again in 7s"), which can echo the prompt.
 */
function getRetryAfterSeconds(error: unknown): number | null {
  const seconds = parseRetryAfterSeconds(readErrorHeader(error, 'retry-after'));
  if (seconds != null) {
    return seconds;
  }
  const ms = parseDecimal(readErrorHeader(error, 'retry-after-ms'));
  return ms == null ? null : ms / 1000;
}

/**
 * The HTTP status, or — when there is none — Bedrock's `$metadata.httpStatusCode`, or the
 * numeric `code` of an error event a provider sent inside an already-open (HTTP 200) stream.
 */
function getRateLimitStatus(error: unknown): number | undefined {
  const { status } = getSafeErrorMetadata(error);
  if (status != null) {
    return status;
  }
  const candidates = [
    readProperty(readProperty(error, '$metadata'), 'httpStatusCode'),
    readProperty(readProperty(error, 'error'), 'code'),
  ];
  return candidates.find((value): value is number => Number.isInteger(value));
}

/**
 * An exhausted quota answers 429 too, but waiting does not clear it. Recognized only by the
 * structured `code` OpenAI sends, on the error or its parsed body. Not by the AsyncCaller's
 * `rateLimitType: 'stop'`: that is a regex over the message, which matches real rate limits
 * ("…/settings/billing", "exceeded your current quota" per minute) and can echo the prompt.
 */
function isQuotaExhausted(error: unknown): boolean {
  return (
    readProperty(error, 'code') === 'insufficient_quota' ||
    readProperty(readProperty(error, 'error'), 'code') === 'insufficient_quota'
  );
}

/**
 * Returns the callback a terminal-run observer invokes with the upstream model
 * error. It reads only status codes, rate-limit headers and the structured quota
 * code: the message and the body text can echo the prompt.
 */
export function createRateLimitReporter({
  events,
  provider,
  model,
  phase,
  userId,
}: RateLimitReporterContext): (error: unknown) => void {
  return (error) => {
    const status = getRateLimitStatus(error);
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
