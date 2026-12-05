import { z } from 'zod';
import type { AgentUpdatePrecondition } from '@librechat/data-schemas';

/**
 * Response header set by `PATCH /api/agents/:id` when it enforced the request's `expected`
 * precondition. A client that sends `expected` must require it: a server without this
 * feature strips the unknown field and applies the write unconditionally, without the header.
 */
export const AGENT_PRECONDITION_HEADER = 'X-Agent-Precondition' as const;
export const AGENT_PRECONDITION_APPLIED = 'applied' as const;
/**
 * The same header's value on `GET /api/agents/:id/expanded`: this server checks `expected`. A
 * client learns it with a read, because a server without the feature would apply even a PATCH
 * meant only as a probe (its MCP gate can rewrite `tools` on an update with no fields).
 */
export const AGENT_PRECONDITION_SUPPORTED = 'supported' as const;

const preconditionSchema: z.ZodType<AgentUpdatePrecondition> = z
  .object({
    updatedAt: z.string().datetime({ offset: true }).optional(),
    version: z.number().int().nonnegative().optional(),
    provider: z.string().min(1).optional(),
    model: z.string().min(1).nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'expected must compare at least one field');

export type TakePreconditionResult =
  | { ok: true; value: AgentUpdatePrecondition | undefined }
  | { ok: false; error: z.ZodIssue[] };

/**
 * Removes `expected` from an agent update body and validates it, so the update schema never
 * sees it and it is never persisted. Absent `expected` keeps the update unconditional, which
 * is what every existing client gets.
 */
export function takeAgentUpdatePrecondition(body: unknown): TakePreconditionResult {
  if (body == null || typeof body !== 'object' || !('expected' in body)) {
    return { ok: true, value: undefined };
  }
  const record = body as Record<string, unknown>;
  const raw = record.expected;
  delete record.expected;
  const parsed = preconditionSchema.safeParse(raw);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, error: parsed.error.issues };
}

/**
 * True when a conditional update leaves the agent's tools as stored: it carries `expected` and
 * does not name `tools`. The MCP permission gate, which rewrites the tool list of an agent its
 * author may no longer extend with MCP, must not run then, or a provider/model change would
 * also drop tools nobody asked to change (and a rollback of that change could not bring back).
 */
export function keepsStoredTools(
  update: { tools?: unknown },
  expected: AgentUpdatePrecondition | undefined,
): boolean {
  return expected != null && update.tools === undefined;
}
