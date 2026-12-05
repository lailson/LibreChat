import { z } from 'zod';
import type {
  ModelCatalog,
  AgentSnapshot,
  RetargetReader,
  AgentRevision,
  RetargetGateway,
  AgentModelUpdate,
} from './types';
import { RetargetGatewayError } from './types';

export interface HttpResponse {
  status: number;
  body: unknown;
  /** Response headers, names in lower case. */
  headers?: Record<string, string>;
}

/**
 * Performs one authenticated request against the stack and returns the parsed JSON body.
 * The caller owns the session (cookies, bearer token, browser context); this module never
 * sees credentials. It must throw only for transport failures.
 */
export type HttpRequest = (
  method: 'GET' | 'PATCH',
  path: string,
  body?: unknown,
) => Promise<HttpResponse>;

/** Mirrors `AGENT_PRECONDITION_HEADER` / `AGENT_PRECONDITION_APPLIED` of the agents API. */
const PRECONDITION_HEADER = 'x-agent-precondition';
const PRECONDITION_APPLIED = 'applied';

const SAFE_ID = /^agent_[A-Za-z0-9_-]{1,64}$/;
const catalogSchema = z.record(z.array(z.string()));
const agentSchema = z.object({ id: z.string() }).passthrough();

/** Rate limiting happens before the handler, so a 429 never applied anything. */
const RETRYABLE_STATUS = new Set([429]);
const TRANSIENT_READ_STATUS = new Set([429, 500, 502, 503, 504]);

function agentPath(id: string, suffix = ''): string {
  if (!SAFE_ID.test(id)) {
    throw new RetargetGatewayError('rejected', 'invalid_id');
  }
  return `/api/agents/${encodeURIComponent(id)}${suffix}`;
}

async function send(
  request: HttpRequest,
  method: 'GET' | 'PATCH',
  path: string,
  body?: unknown,
): Promise<HttpResponse> {
  try {
    return await request(method, path, body);
  } catch {
    throw new RetargetGatewayError(method === 'GET' ? 'transient' : 'uncertain', 'network');
  }
}

function readFailure(status: number): RetargetGatewayError {
  return new RetargetGatewayError(
    TRANSIENT_READ_STATUS.has(status) ? 'transient' : 'rejected',
    `http_${status}`,
  );
}

function writeFailure(status: number): RetargetGatewayError {
  /** The precondition failed: the agent changed since the revision we sent; nothing written. */
  if (status === 409) return new RetargetGatewayError('rejected', 'precondition_failed');
  if (RETRYABLE_STATUS.has(status)) return new RetargetGatewayError('transient', `http_${status}`);
  /** A 5xx may come after the write landed (e.g. a failure while building the response). */
  if (status >= 500) return new RetargetGatewayError('uncertain', `http_${status}`);
  return new RetargetGatewayError('rejected', `http_${status}`);
}

export function createRetargetReader(request: HttpRequest): RetargetReader {
  return {
    async getAgent(id: string): Promise<AgentSnapshot | null> {
      /** `/expanded` requires EDIT on the agent, the same ACL the write will need. */
      const response = await send(request, 'GET', agentPath(id, '/expanded'));
      if (response.status === 404) return null;
      if (response.status !== 200) throw readFailure(response.status);
      const parsed = agentSchema.safeParse(response.body);
      if (!parsed.success || parsed.data.id !== id) {
        throw new RetargetGatewayError('rejected', 'unexpected_body');
      }
      return parsed.data as AgentSnapshot;
    },

    async getCatalog(): Promise<ModelCatalog> {
      const response = await send(request, 'GET', '/api/models');
      if (response.status !== 200) throw readFailure(response.status);
      const parsed = catalogSchema.safeParse(response.body);
      if (!parsed.success) throw new RetargetGatewayError('rejected', 'unexpected_body');
      return parsed.data;
    },
  };
}

/**
 * Uses the app's own `PATCH /api/agents/:id`, so the write goes through the ACL middleware,
 * the update validation and `updateAgent`'s version history exactly as an editor's save does.
 * Every write carries `expected` (docs/agent-update-precondition.md): the server applies it
 * only on the revision it was decided on. A success without the server's confirmation that it
 * checked the precondition (an older server strips the field) is reported as `unprotected`.
 */
export function createRetargetGateway(request: HttpRequest): RetargetGateway {
  return {
    ...createRetargetReader(request),
    async probePrecondition(id: string, expected: AgentRevision) {
      /** Only `expected`: a server with the precondition checks it and writes nothing; one
       *  without it strips the field and answers 200 for an update with no fields. */
      const body = {
        expected: {
          updatedAt: expected.updatedAt,
          version: expected.version,
          provider: expected.provider,
          model: expected.model,
        },
      };
      let response: HttpResponse;
      try {
        response = await request('PATCH', agentPath(id), body);
      } catch (error) {
        if (error instanceof RetargetGatewayError) throw error;
        throw new RetargetGatewayError('transient', 'network');
      }
      if (response.status === 409) {
        throw new RetargetGatewayError('rejected', 'precondition_failed');
      }
      if (response.status !== 200) throw readFailure(response.status);
      if (response.headers?.[PRECONDITION_HEADER] !== PRECONDITION_APPLIED) {
        throw new RetargetGatewayError('unprotected', 'precondition_not_applied');
      }
    },
    async updateAgent(id: string, update: AgentModelUpdate, expected: AgentRevision) {
      /** Built field by field: nothing but provider, model and the precondition is sent. */
      const body = {
        provider: update.provider,
        model: update.model,
        expected: {
          updatedAt: expected.updatedAt,
          version: expected.version,
          provider: expected.provider,
          model: expected.model,
        },
      };
      const response = await send(request, 'PATCH', agentPath(id), body);
      if (response.status !== 200) throw writeFailure(response.status);
      if (response.headers?.[PRECONDITION_HEADER] !== PRECONDITION_APPLIED) {
        throw new RetargetGatewayError('unprotected', 'precondition_not_applied');
      }
    },
  };
}
