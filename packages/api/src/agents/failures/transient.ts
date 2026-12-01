import { AsyncCaller } from '@langchain/core/utils/async_caller';
import { readProperty, getSafeErrorMetadata } from '../../utils/errors';

/** How a failed model request should be treated before any token reached the user. */
export type ProviderFailureKind = 'transient' | 'definitive' | 'unknown';

/**
 * A provider sentence that asks to be retried. OpenRouter answers a credit check that timed out
 * with "could not verify available credits for this request in time. Retry shortly." — a hiccup on
 * their side, not a lack of credits, which arrives as 402 "Insufficient credits".
 */
const RETRY_SHORTLY = /\bretry shortly\b|could not verify available credits/i;
/** A second attempt cannot fix these: the request, the key, the account or the content is the problem. */
const DEFINITIVE_STATUSES = new Set([400, 401, 402, 403, 404, 413, 422]);
const TRANSIENT_STATUSES = new Set([429, 502, 503, 504]);
const CONTENT_CODES = new Set(['content_filter', 'content_policy_violation', 'ContentFilter']);
const MAX_MESSAGE_READ = 2000;

function readMessage(error: object): string | undefined {
  const message = readProperty(error, 'message');
  return typeof message === 'string' ? message.slice(0, MAX_MESSAGE_READ) : undefined;
}

function readCode(error: object): unknown {
  return readProperty(error, 'code') ?? readProperty(readProperty(error, 'error'), 'code');
}

function isRetryShortly(error: object): boolean {
  const message = readMessage(error);
  return message != null && RETRY_SHORTLY.test(message);
}

/**
 * Transient: the provider said to retry shortly, or answered 429/502/503/504. Definitive: a
 * content rejection, or a client, auth or credit status. The provider's "retry shortly" wins over
 * its status, since that sentence is all that tells a timed-out credit check from a real 402.
 */
export function classifyProviderFailure(error: unknown): ProviderFailureKind {
  if (error == null || typeof error !== 'object') {
    return 'unknown';
  }
  const code = readCode(error);
  if (typeof code === 'string' && CONTENT_CODES.has(code)) {
    return 'definitive';
  }
  if (isRetryShortly(error)) {
    return 'transient';
  }
  const { status } = getSafeErrorMetadata(error);
  if (status != null && DEFINITIVE_STATUSES.has(status)) {
    return 'definitive';
  }
  return status != null && TRANSIENT_STATUSES.has(status) ? 'transient' : 'unknown';
}

export type FailedAttemptHandler = (error: unknown) => unknown;

/** LangChain's own policy, which this handler defers to for every failure it does not own. */
const defaultFailedAttemptHandler = (
  new AsyncCaller({}) as unknown as { onFailedAttempt: FailedAttemptHandler }
).onFailedAttempt;

export interface TransientRetryOptions {
  /** Policy for every failure other than "retry shortly"; LangChain's default when omitted. */
  fallback?: FailedAttemptHandler;
  /** Told about each extra attempt, so operators can count them. A throw here is contained. */
  onRetry?: (error: unknown) => void;
}

/**
 * `onFailedAttempt` for a model client: one more attempt when the provider says to retry shortly,
 * LangChain's default policy for everything else — which already retries 429 (honoring a short
 * Retry-After) and 5xx, and never 400–403.
 *
 * LangChain's caller wraps the request that opens a response, never a stream being read, so the
 * extra attempt happens before any token reaches the user and inside the same model call:
 * admission, the balance reservation and usage settlement all see one call. The budget is one per
 * caller; a client builds its caller per instance, and the graph builds a client per model call.
 * `pRetry`'s randomized backoff (1–2 s) is the wait.
 */
export function createTransientRetryHandler({
  fallback = defaultFailedAttemptHandler,
  onRetry,
}: TransientRetryOptions = {}): FailedAttemptHandler {
  const retriedCallers = new WeakSet<object>();
  const sharedBudget = {};
  return function onFailedAttempt(this: unknown, error: unknown): unknown {
    if (
      error == null ||
      typeof error !== 'object' ||
      classifyProviderFailure(error) !== 'transient' ||
      !isRetryShortly(error)
    ) {
      return fallback.call(this, error);
    }
    /* LangChain calls the handler as a method of the caller; anything else shares one budget. */
    const budget = this != null && typeof this === 'object' ? this : sharedBudget;
    if (retriedCallers.has(budget)) {
      throw error;
    }
    retriedCallers.add(budget);
    try {
      onRetry?.(error);
    } catch {
      /* Observability must not change how the request fails. */
    }
    return undefined;
  };
}

type RetryClientOptions = {
  onFailedAttempt?: FailedAttemptHandler;
  fallbacks?: Array<{ clientOptions?: { onFailedAttempt?: FailedAttemptHandler } }>;
};

/**
 * Installs the transient retry on a model client's options and on each fallback's, unless the
 * configuration already chose its own `onFailedAttempt`.
 */
export function withTransientRetry<T extends object>(
  options: T,
  enabled: boolean,
  retryOptions: TransientRetryOptions = {},
): T & RetryClientOptions {
  const current = options as T & RetryClientOptions;
  if (!enabled) {
    return current;
  }
  const withHandler: T & RetryClientOptions = {
    ...current,
    onFailedAttempt: current.onFailedAttempt ?? createTransientRetryHandler(retryOptions),
  };
  if (Array.isArray(current.fallbacks)) {
    withHandler.fallbacks = current.fallbacks.map((fallback) => ({
      ...fallback,
      clientOptions: withTransientRetry({ ...(fallback.clientOptions ?? {}) }, true, retryOptions),
    }));
  }
  return withHandler;
}
