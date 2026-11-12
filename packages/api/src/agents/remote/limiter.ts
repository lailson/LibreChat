import { rateLimit } from 'express-rate-limit';
import { logger } from '@librechat/data-schemas';
import type { AugmentedRequest, Store } from 'express-rate-limit';
import type { Request, RequestHandler } from 'express';
import { getRateLimitReset } from '~/utils/limiter';
import { limiterCache } from '~/cache/cacheFactory';

type AuthenticatedRequest = Request & { user?: { id?: string } };

/** A finite count above zero, or `undefined` for an unset, empty or invalid value. */
function positiveNumber(value: string | undefined): number | undefined {
  if (value == null || value.trim() === '') {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export interface AgentApiUserLimiterOptions {
  /** Read on the first request, after startup projected `rateLimits.agentApi` into it. */
  env?: NodeJS.ProcessEnv;
  createStore?: (prefix: string) => Store | undefined;
}

/**
 * Per-user limit on remote agent execution (`/v1/chat/completions`, `/v1/responses`), set by
 * `rateLimits.agentApi` (`AGENT_API_USER_MAX`, `AGENT_API_USER_WINDOW` in minutes, default 1).
 * Without a valid `userMax` it lets every request through, as before the limit existed. Past the
 * limit it answers an OpenAI-shaped JSON 429 with `Retry-After`. It records no violation:
 * API-key routes do not check bans, so a ban earned by a script would lock the user out of the
 * chat while leaving the API open.
 */
export function createAgentApiUserLimiter({
  env = process.env,
  createStore = limiterCache,
}: AgentApiUserLimiterOptions = {}): RequestHandler {
  let limiter: RequestHandler | undefined;
  return (req, res, next) => {
    if (limiter == null) {
      const max = positiveNumber(env.AGENT_API_USER_MAX);
      if (max == null) {
        if (env.AGENT_API_USER_MAX?.trim()) {
          logger.warn('[AgentApiLimiter] Ignoring an invalid AGENT_API_USER_MAX; no limit applies');
        }
        limiter = (_req, _res, pass) => pass();
      } else {
        const windowMs = (positiveNumber(env.AGENT_API_USER_WINDOW) ?? 1) * 60 * 1000;
        limiter = rateLimit({
          windowMs,
          max,
          handler: (limitedReq, limitedRes) => {
            const { retryAfterSeconds } = getRateLimitReset(
              (limitedReq as AugmentedRequest).rateLimit,
              windowMs,
            );
            limitedRes.set('Retry-After', String(retryAfterSeconds));
            return limitedRes.status(429).json({
              error: {
                message: 'Rate limit exceeded. Retry later.',
                type: 'rate_limit_error',
                param: null,
                code: 'rate_limit_exceeded',
              },
            });
          },
          keyGenerator: (limitedReq) => String((limitedReq as AuthenticatedRequest).user?.id ?? ''),
          store: createStore('agent_api_user_limiter'),
        });
      }
    }
    return limiter(req, res, next);
  };
}
