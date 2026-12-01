import {
  AsyncCaller,
  parseRetryAfterMs,
  classifyRateLimitError,
} from '@langchain/core/utils/async_caller';
import { readProperty, getSafeErrorMetadata } from '../../utils/errors';

/**
 * OpenRouter's answer when its credit check times out: "OpenRouter could not verify available
 * credits for this request in time. Retry shortly." A hiccup on their side, not a lack of credits.
 */
const CREDIT_CHECK_TIMEOUT = /could not verify available credits\b[^\n]*\bretry shortly/i;
/** A real lack of credits or quota, whatever else the message says. */
const CREDIT_EXHAUSTED =
  /insufficient[ _-]?(?:credits|quota|balance|funds)|out of credits|quota (?:has been )?exhausted|credit balance|usage quota|exceeded (?:your|the current|the available)[^\n]*quota/i;
/** Above this, a provider asking to wait means "not now", and the default refusal stands. */
const MAX_RETRY_AFTER_MS = 5000;
const CREDIT_CODES = new Set([
  'insufficient_quota',
  'insufficient_credits',
  'billing_hard_limit_reached',
]);
const CONTENT_CODES = new Set(['content_filter', 'content_policy_violation', 'ContentFilter']);
/** Auth and payment: no number of attempts fixes these, so they are never retried. */
const NEVER_RETRIED_STATUSES = new Set([401, 402, 403]);
const MAX_MESSAGE_READ = 2000;

function readMessage(error: object): string | undefined {
  const message = readProperty(error, 'message');
  return typeof message === 'string' ? message.slice(0, MAX_MESSAGE_READ) : undefined;
}

function readCode(error: object): unknown {
  return readProperty(error, 'code') ?? readProperty(readProperty(error, 'error'), 'code');
}

function readRetryAfterMs(error: object): number | undefined {
  for (const headers of [
    readProperty(error, 'headers'),
    readProperty(readProperty(error, 'response'), 'headers'),
  ]) {
    if (headers == null || typeof headers !== 'object') {
      continue;
    }
    const get = readProperty(headers, 'get');
    const value =
      typeof get === 'function'
        ? (get as (name: string) => unknown).call(headers, 'retry-after')
        : (readProperty(headers, 'retry-after') ?? readProperty(headers, 'Retry-After'));
    if (typeof value === 'string') {
      return parseRetryAfterMs(value);
    }
  }
  return undefined;
}

/**
 * Whether LangChain's own rate-limit reading says to stop (quota or credits exhausted) or to wait
 * longer than a short retry: either way its refusal must stand.
 */
function isRateLimitRefusal(error: object): boolean {
  const rateLimit = classifyRateLimitError(error);
  if (rateLimit?.action === 'stop') {
    return true;
  }
  const retryAfterMs = rateLimit?.retryAfterMs ?? readRetryAfterMs(error);
  return retryAfterMs != null && retryAfterMs > MAX_RETRY_AFTER_MS;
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
 * Whether `pRetry` will make another attempt after this failure. LangChain's caller hands the
 * handler only the error, so the attempt number is counted per caller (`this`): the agents library
 * builds a fresh client for each model call and each fallback, so one caller serves one call. A
 * caller reused across calls only overcounts, which can withhold the extra attempt but never spends
 * it on a retry that does not happen. No readable `maxRetries` means no retry is assumed.
 */
function hasRetryLeft(caller: unknown, failedAttempts: number): boolean {
  const maxRetries = readProperty(caller, 'maxRetries');
  return typeof maxRetries === 'number' && failedAttempts <= maxRetries;
}

/**
 * `onFailedAttempt` for one run's model clients (one `createRun`). LangChain's default policy decides first —
 * it already retries 429 (honoring a short Retry-After) and 5xx, and refuses 400–413 — and this
 * handler only overrules a refusal, once per run, for OpenRouter's credit check timeout, and only
 * when the caller still has a retry left: otherwise `pRetry` would stop anyway, and the run's extra
 * attempt stays available to a fallback.
 *
 * LangChain's caller wraps the request that opens a response, never a stream being read, so the
 * extra attempt happens before any token reaches the user and inside the same model call:
 * admission, the balance reservation and usage settlement all see one call. Share one handler
 * across a run's clients and fallbacks; the budget lives in it, so a new run starts fresh.
 * `pRetry`'s randomized backoff (1–2 s) is the wait.
 */
export function createTransientRetryHandler({
  fallback = defaultFailedAttemptHandler,
  onRetry,
}: TransientRetryOptions = {}): FailedAttemptHandler {
  let extraAttemptUsed = false;
  const failedAttempts = new WeakMap<object, number>();
  return function onFailedAttempt(this: unknown, error: unknown): unknown {
    const caller = typeof this === 'object' && this != null ? this : undefined;
    const attempts = (caller ? (failedAttempts.get(caller) ?? 0) : 0) + 1;
    if (caller) {
      failedAttempts.set(caller, attempts);
    }
    try {
      return fallback.call(this, error);
    } catch (refusal) {
      if (
        extraAttemptUsed ||
        !hasRetryLeft(caller, attempts) ||
        !isCreditCheckTimeout(error) ||
        isRateLimitRefusal(error as object)
      ) {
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
 * Installs `handler` on a model client's options and on each fallback's. A configuration that set
 * its own `onFailedAttempt` keeps it, fallbacks included. Pass one handler per run.
 */
export function withTransientRetry<T extends object>(
  options: T,
  handler: FailedAttemptHandler | undefined,
): T & RetryClientOptions {
  const current = options as T & RetryClientOptions;
  if (handler == null || current.onFailedAttempt != null) {
    return current;
  }
  const withHandler: T & RetryClientOptions = { ...current, onFailedAttempt: handler };
  if (Array.isArray(current.fallbacks)) {
    withHandler.fallbacks = current.fallbacks.map((fallback) => ({
      ...fallback,
      clientOptions: withTransientRetry({ ...(fallback.clientOptions ?? {}) }, handler),
    }));
  }
  return withHandler;
}
