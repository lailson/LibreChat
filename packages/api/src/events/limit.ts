import type { ProviderEventPhase, ProviderEventEmitter } from './types';
import { getSafeErrorMetadata } from '../utils/errors';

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

function readProperty(value: unknown, property: string): unknown {
  if (value == null || (typeof value !== 'object' && typeof value !== 'function')) {
    return undefined;
  }
  try {
    return Reflect.get(value, property);
  } catch {
    return undefined;
  }
}

/** Reads one header from a fetch `Headers` or a plain record, as the provider SDKs expose either. */
function readHeader(headers: unknown, name: string): string | undefined {
  const get = readProperty(headers, 'get');
  if (typeof get === 'function') {
    try {
      const value: unknown = get.call(headers, name);
      return typeof value === 'string' ? value : undefined;
    } catch {
      return undefined;
    }
  }
  const value = readProperty(headers, name) ?? readProperty(headers, 'Retry-After');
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

function getRetryAfterSeconds(error: unknown): number | null {
  const header =
    readHeader(readProperty(error, 'headers'), 'retry-after') ??
    readHeader(readProperty(readProperty(error, 'response'), 'headers'), 'retry-after');
  return parseRetryAfterSeconds(header);
}

/**
 * Returns the callback a terminal-run observer invokes with the upstream model
 * error. It reads only the status and the `Retry-After` header: the message and
 * the body can echo the prompt, so neither is ever looked at.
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
    if (status == null || !RATE_LIMIT_STATUSES.has(status)) {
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
