import { AsyncCaller } from '@langchain/core/utils/async_caller';
import { readProperty, getSafeErrorMetadata } from '../../utils/errors';

/** How a failed model request should be treated before any token reached the user. */
export type ProviderFailureKind = 'transient' | 'definitive' | 'unknown';

/**
 * OpenRouter's answer when its credit check times out: "OpenRouter could not verify available
 * credits for this request in time. Retry shortly." A hiccup on their side, not a lack of credits.
 */
const CREDIT_CHECK_TIMEOUT = /could not verify available credits\b[^\n]*\bretry shortly/i;
/** A real lack of credits or quota, whatever else the message says. */
const CREDIT_EXHAUSTED = /insufficient[ _](?:credits|quota|balance|funds)/i;
const CREDIT_CODES = new Set([
  'insufficient_quota',
  'insufficient_credits',
  'billing_hard_limit_reached',
]);
const CONTENT_CODES = new Set(['content_filter', 'content_policy_violation', 'ContentFilter']);
/** Auth and payment: no number of attempts fixes these, so they are never retried. */
const NEVER_RETRIED_STATUSES = new Set([401, 402, 403]);
const DEFINITIVE_STATUSES = new Set([400, 404, 413, 422]);
const TRANSIENT_STATUSES = new Set([429, 502, 503, 504]);
const MAX_MESSAGE_READ = 2000;

function readMessage(error: object): string | undefined {
  const message = readProperty(error, 'message');
  return typeof message === 'string' ? message.slice(0, MAX_MESSAGE_READ) : undefined;
}

function readCode(error: object): unknown {
  return readProperty(error, 'code') ?? readProperty(readProperty(error, 'error'), 'code');
}

function isRefusedForGood(error: object): boolean {
  const code = readCode(error);
  if (typeof code === 'string' && (CONTENT_CODES.has(code) || CREDIT_CODES.has(code))) {
    return true;
  }
  const { status } = getSafeErrorMetadata(error);
  if (status != null && NEVER_RETRIED_STATUSES.has(status)) {
    return true;
  }
  const message = readMessage(error);
  return message != null && CREDIT_EXHAUSTED.test(message);
}

/** OpenRouter's credit check timeout, and nothing that also reads as an auth or credit refusal. */
export function isCreditCheckTimeout(error: unknown): boolean {
  if (error == null || typeof error !== 'object' || isRefusedForGood(error)) {
    return false;
  }
  const message = readMessage(error);
  return message != null && CREDIT_CHECK_TIMEOUT.test(message);
}

/**
 * Transient: OpenRouter's credit check timeout, or 429/502/503/504. Definitive: auth, payment,
 * credit, quota or content refusals — even when their text also says to retry — and other client
 * errors. Everything else is unknown.
 */
export function classifyProviderFailure(error: unknown): ProviderFailureKind {
  if (error == null || typeof error !== 'object') {
    return 'unknown';
  }
  if (isRefusedForGood(error)) {
    return 'definitive';
  }
  if (isCreditCheckTimeout(error)) {
    return 'transient';
  }
  const { status } = getSafeErrorMetadata(error);
  if (status != null && TRANSIENT_STATUSES.has(status)) {
    return 'transient';
  }
  return status != null && DEFINITIVE_STATUSES.has(status) ? 'definitive' : 'unknown';
}

export type FailedAttemptHandler = (error: unknown) => unknown;

/** LangChain's own policy, which this handler defers to first, for every failure. */
const defaultFailedAttemptHandler = (
  new AsyncCaller({}) as unknown as { onFailedAttempt: FailedAttemptHandler }
).onFailedAttempt;

export interface TransientRetryOptions {
  /** Policy consulted first for every failure; LangChain's default when omitted. */
  fallback?: FailedAttemptHandler;
  /** Told about the extra attempt, so operators can count them. A throw here is contained. */
  onRetry?: (error: unknown) => void;
}

/**
 * `onFailedAttempt` for one request's model clients. LangChain's default policy decides first —
 * it already retries 429 (honoring a short Retry-After) and 5xx, and refuses 400–413 — and this
 * handler only overrules a refusal, once per request, for OpenRouter's credit check timeout.
 *
 * LangChain's caller wraps the request that opens a response, never a stream being read, so the
 * extra attempt happens before any token reaches the user and inside the same model call:
 * admission, the balance reservation and usage settlement all see one call. Share one handler
 * across a request's clients and fallbacks; the budget lives in it, so a new request starts fresh.
 * `pRetry`'s randomized backoff (1–2 s) is the wait.
 */
export function createTransientRetryHandler({
  fallback = defaultFailedAttemptHandler,
  onRetry,
}: TransientRetryOptions = {}): FailedAttemptHandler {
  let extraAttemptUsed = false;
  return function onFailedAttempt(this: unknown, error: unknown): unknown {
    try {
      return fallback.call(this, error);
    } catch (refusal) {
      if (extraAttemptUsed || !isCreditCheckTimeout(error)) {
        throw refusal;
      }
      extraAttemptUsed = true;
      try {
        onRetry?.(error);
      } catch {
        /* Observability must not change how the request fails. */
      }
      return undefined;
    }
  };
}

type RetryClientOptions = {
  onFailedAttempt?: FailedAttemptHandler;
  fallbacks?: Array<{ clientOptions?: { onFailedAttempt?: FailedAttemptHandler } }>;
};

/**
 * Installs `handler` on a model client's options and on each fallback's, unless the
 * configuration already chose its own `onFailedAttempt`. Pass one handler per request.
 */
export function withTransientRetry<T extends object>(
  options: T,
  handler: FailedAttemptHandler | undefined,
): T & RetryClientOptions {
  const current = options as T & RetryClientOptions;
  if (handler == null) {
    return current;
  }
  const withHandler: T & RetryClientOptions = {
    ...current,
    onFailedAttempt: current.onFailedAttempt ?? handler,
  };
  if (Array.isArray(current.fallbacks)) {
    withHandler.fallbacks = current.fallbacks.map((fallback) => ({
      ...fallback,
      clientOptions: withTransientRetry({ ...(fallback.clientOptions ?? {}) }, handler),
    }));
  }
  return withHandler;
}
