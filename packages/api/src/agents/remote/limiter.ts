import { rateLimit } from 'express-rate-limit';
import type { AugmentedRequest, Store } from 'express-rate-limit';
import type { TCustomConfig } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';
import type { ServerRequest } from '~/types/http';
import { getRateLimitReset } from '~/utils/limiter';

export interface AgentRateLimiterOptions {
  windowMs: number;
  /** The request's limit; `undefined` lets the request through without counting it. */
  max: (req: ServerRequest) => number | undefined;
  keyGenerator: (req: ServerRequest) => string;
  /** JSON body of the 429, sent with `Retry-After`. */
  body: Record<string, unknown>;
  /** Shared counter store (e.g. Redis) from the caller; omitted, counts stay in this process. */
  store?: Store;
}

/** A finite count above zero, or `undefined` for an unset or invalid value. */
export function positiveLimit(value: unknown): number | undefined {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Per-principal limiter shared by the remote agent routes (execution and event admission): a
 * JSON 429 with `Retry-After`, and no violation recorded, because API-key routes do not check
 * bans and a ban earned by a script would lock the user out of the chat while leaving the API
 * open. A request whose limit resolves to `undefined` is not limited.
 */
export function createAgentRateLimiter({
  windowMs,
  max,
  keyGenerator,
  body,
  store,
}: AgentRateLimiterOptions): RequestHandler {
  return rateLimit({
    windowMs,
    max: (req) => max(req as ServerRequest) ?? 0,
    skip: (req) => max(req as ServerRequest) == null,
    handler: (limitedReq, limitedRes) => {
      const { retryAfterSeconds } = getRateLimitReset(
        (limitedReq as AugmentedRequest).rateLimit,
        windowMs,
      );
      limitedRes.set('Retry-After', String(retryAfterSeconds));
      return limitedRes.status(429).type('application/json').json(body);
    },
    keyGenerator: (req) => keyGenerator(req as ServerRequest),
    store,
  });
}

/**
 * The tenant's per-minute execution limit. Base YAML lives under `config.rateLimits`; a tenant
 * config override is merged at the top level (`mergeConfigOverrides` maps no AppConfig field for
 * `rateLimits`), so the override wins field by field over the base.
 */
export function getAgentApiRequestsPerMinute(appConfig?: AppConfig): number | undefined {
  const overridden = (appConfig as { rateLimits?: TCustomConfig['rateLimits'] } | undefined)
    ?.rateLimits;
  return positiveLimit(
    overridden?.agentApi?.requestsPerMinute ??
      appConfig?.config?.rateLimits?.agentApi?.requestsPerMinute,
  );
}

/**
 * Per-user limit on remote agent execution (`/v1/chat/completions`, `/v1/responses`), read on
 * every request from the tenant's `rateLimits.agentApi.requestsPerMinute`. Unset, the API is not
 * limited, as before the setting existed. Past the limit it answers an OpenAI-shaped 429. Tenants
 * can share one store, so a user's bucket is named within their tenant.
 */
export function createAgentApiUserLimiter({ store }: { store?: Store } = {}): RequestHandler {
  return createAgentRateLimiter({
    windowMs: 60 * 1000,
    max: (req) => getAgentApiRequestsPerMinute(req.config),
    keyGenerator: (req) => `${req.user?.tenantId ?? ''}:${req.user?.id ?? ''}`,
    body: {
      error: {
        message: 'Rate limit exceeded. Retry later.',
        type: 'rate_limit_error',
        param: null,
        code: 'rate_limit_exceeded',
      },
    },
    store,
  });
}
