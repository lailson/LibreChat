import { z } from 'zod';
import type { RetargetList } from './types';

/** Upper bound on one run; a fleet larger than this is split by stack anyway. */
export const MAX_RETARGET_AGENTS = 500;

const AGENT_ID = /^agent_[A-Za-z0-9_-]{1,64}$/;
const STACK_LABEL = /^[a-z0-9][a-z0-9-]{0,40}$/;

const modelRefSchema = z
  .object({
    provider: z.string().trim().min(1).max(128),
    model: z.string().trim().min(1).max(128),
  })
  .strict();

/** https, or http only for a local test stack; normalized to the URL origin. */
export function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    const allowed = url.protocol === 'https:' || (url.protocol === 'http:' && local);
    const bare = url.pathname === '/' && !url.search && !url.hash && !url.username;
    return allowed && bare ? url.origin : null;
  } catch {
    return null;
  }
}

const listSchema = z
  .object({
    stack: z.string().regex(STACK_LABEL),
    origin: z
      .string()
      .refine((value) => normalizeOrigin(value) != null, 'must be an https origin')
      .transform((value) => normalizeOrigin(value) as string),
    tenantId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .nullable(),
    target: modelRefSchema,
    agents: z
      .array(z.object({ id: z.string().regex(AGENT_ID), from: modelRefSchema }).strict())
      .min(1)
      .max(MAX_RETARGET_AGENTS),
  })
  .strict();

export type ParseListResult =
  | { ok: true; value: RetargetList }
  | { ok: false; error: { code: string; message: string } };

/**
 * Validates the operator's list. Unknown keys, duplicate ids and an entry already on the
 * target are refused so the list stays an explicit, reviewable statement of intent.
 */
export function parseRetargetList(input: unknown): ParseListResult {
  const parsed = listSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      error: {
        code: 'invalid_list',
        message: `${issue.path.join('.') || '(root)'}: ${issue.message}`,
      },
    };
  }

  const seen = new Set<string>();
  for (const entry of parsed.data.agents) {
    if (seen.has(entry.id)) {
      return { ok: false, error: { code: 'duplicate_agent', message: `duplicate id ${entry.id}` } };
    }
    seen.add(entry.id);
    const { target } = parsed.data;
    if (entry.from.provider === target.provider && entry.from.model === target.model) {
      return {
        ok: false,
        error: { code: 'source_is_target', message: `${entry.id} already lists the target model` },
      };
    }
  }

  return { ok: true, value: parsed.data };
}
