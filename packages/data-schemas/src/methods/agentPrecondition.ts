import type { FilterQuery } from 'mongoose';
import type { IAgent } from '~/types';

/**
 * What a caller read before writing, to make an agent update conditional on nothing having
 * changed since (optimistic concurrency). Every field given must still hold for the write to
 * land; omitted fields are not compared.
 *
 * - `updatedAt`: the agent's `updatedAt` as an ISO timestamp, from any read of the agent.
 * - `version`: the count of `versions` (the `version` field reads return).
 * - `provider` / `model`: the values the caller expects to replace.
 */
export interface AgentUpdatePrecondition {
  updatedAt?: string;
  version?: number;
  provider?: string;
  model?: string | null;
}

export type AgentPreconditionField = keyof AgentUpdatePrecondition;

export const AGENT_PRECONDITION_FAILED = 'agent_precondition_failed' as const;

/**
 * The agent no longer matches the caller's read. Carries field names only: values could be
 * another editor's configuration, which the caller may not be entitled to see.
 */
export class AgentPreconditionError extends Error {
  readonly statusCode = 409 as const;
  readonly code: typeof AGENT_PRECONDITION_FAILED = AGENT_PRECONDITION_FAILED;
  readonly details: { code: typeof AGENT_PRECONDITION_FAILED; fields: AgentPreconditionField[] };

  constructor(fields: AgentPreconditionField[]) {
    super('Agent changed since it was read');
    this.name = 'AgentPreconditionError';
    this.details = { code: AGENT_PRECONDITION_FAILED, fields };
  }
}

type StoredRevision = Pick<IAgent, 'provider' | 'model'> & {
  updatedAt?: Date;
  versions?: unknown[];
};

/** Fields of `expected` that the stored agent does not satisfy. */
export function mismatchedFields(
  stored: StoredRevision,
  expected: AgentUpdatePrecondition,
): AgentPreconditionField[] {
  const fields: AgentPreconditionField[] = [];
  if (expected.updatedAt !== undefined) {
    const storedAt = stored.updatedAt ? new Date(stored.updatedAt).getTime() : NaN;
    if (storedAt !== new Date(expected.updatedAt).getTime()) fields.push('updatedAt');
  }
  if (expected.version !== undefined && (stored.versions?.length ?? 0) !== expected.version) {
    fields.push('version');
  }
  if (expected.provider !== undefined && stored.provider !== expected.provider) {
    fields.push('provider');
  }
  if (expected.model !== undefined && (stored.model ?? null) !== expected.model) {
    fields.push('model');
  }
  return fields;
}

/**
 * The same conditions as a query filter, so the database checks them atomically with the
 * write. `version` is compared on the array size in the stored document, not on a counter the
 * caller could race; `model: null` also matches a missing field.
 */
export function preconditionFilter(expected: AgentUpdatePrecondition): FilterQuery<IAgent> {
  const filter: FilterQuery<IAgent> = {};
  if (expected.updatedAt !== undefined) filter.updatedAt = new Date(expected.updatedAt);
  if (expected.provider !== undefined) filter.provider = expected.provider;
  if (expected.model !== undefined) filter.model = expected.model;
  if (expected.version !== undefined) {
    filter.$expr = { $eq: [{ $size: { $ifNull: ['$versions', []] } }, expected.version] };
  }
  return filter;
}

/** Throws `AgentPreconditionError` when `stored` does not satisfy `expected`. */
export function assertAgentPrecondition(
  stored: StoredRevision,
  expected: AgentUpdatePrecondition,
): void {
  const fields = mismatchedFields(stored, expected);
  if (fields.length > 0) throw new AgentPreconditionError(fields);
}
