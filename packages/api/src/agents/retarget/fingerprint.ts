import { createHash } from 'node:crypto';
import { Constants } from 'librechat-data-provider';
import type { AgentObservation, AgentSnapshot, FacetDigest, FacetName } from './types';

/**
 * Fields the migration may change or the server rewrites on every read or write. Everything
 * else in the document is "preserved" and takes part in the `document` digest, so a field this
 * module does not know about is still covered.
 */
const VOLATILE_FIELDS = new Set([
  '_id',
  '__v',
  'provider',
  'model',
  'version',
  'versions',
  'updatedAt',
  'createdAt',
  'author',
  'owner_contact',
  'isPublic',
]);

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }
  if (value != null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.keys(record)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        if (record[key] !== undefined) {
          acc[key] = canonical(record[key]);
        }
        return acc;
      }, {});
  }
  return value;
}

export function digestOf(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(value ?? null)))
    .digest('hex');
}

function facet(count: number, value: unknown): FacetDigest {
  return { count, digest: digestOf(value) };
}

function withoutModel(parameters: AgentSnapshot['model_parameters']): Record<string, unknown> {
  const { model: _model, ...rest } = parameters ?? {};
  return rest;
}

function fileIdCount(resources: AgentSnapshot['tool_resources']): number {
  return Object.values(resources ?? {}).reduce<number>((total, resource) => {
    const ids = (resource as { file_ids?: unknown } | null)?.file_ids;
    return total + (Array.isArray(ids) ? ids.length : 0);
  }, 0);
}

function graphCount(agent: AgentSnapshot): number {
  const edges = Array.isArray(agent.edges) ? agent.edges.length : 0;
  const subagents = agent.subagents as
    | { agent_ids?: unknown[]; graphs?: unknown[] }
    | null
    | undefined;
  return edges + (subagents?.agent_ids?.length ?? 0) + (subagents?.graphs?.length ?? 0);
}

/** The document with its volatile fields removed; an S3 avatar URL is re-signed per read. */
function preservedDocument(agent: AgentSnapshot): Record<string, unknown> {
  const preserved: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(agent)) {
    if (!VOLATILE_FIELDS.has(key)) {
      preserved[key] = value;
    }
  }
  preserved.model_parameters = withoutModel(agent.model_parameters);
  if (agent.avatar != null && typeof agent.avatar === 'object') {
    const { filepath: _filepath, ...avatar } = agent.avatar as Record<string, unknown>;
    preserved.avatar = avatar;
  }
  return preserved;
}

export function facetsOf(agent: AgentSnapshot): Record<FacetName, FacetDigest> {
  const tools = agent.tools ?? [];
  const mcpTools = tools.filter((tool) => tool.includes(Constants.mcp_delimiter));
  const parameters = withoutModel(agent.model_parameters);
  return {
    tools: facet(tools.length, tools),
    mcp: facet(mcpTools.length, { tools: mcpTools, servers: agent.mcpServerNames ?? [] }),
    files: facet(fileIdCount(agent.tool_resources), agent.tool_resources ?? {}),
    graph: facet(graphCount(agent), {
      subagents: agent.subagents ?? null,
      edges: agent.edges ?? [],
    }),
    parameters: facet(Object.keys(parameters).length, parameters),
    document: facet(0, preservedDocument(agent)),
  };
}

export function observe(agent: AgentSnapshot): AgentObservation {
  const parameterModel = agent.model_parameters?.model;
  return {
    provider: agent.provider ?? null,
    model: agent.model ?? null,
    parameterModel: typeof parameterModel === 'string' ? parameterModel : null,
    version: typeof agent.version === 'number' ? agent.version : null,
    updatedAt: agent.updatedAt != null ? String(agent.updatedAt) : null,
    facets: facetsOf(agent),
  };
}

/** Names of the facets whose digest differs between two observations. */
export function changedFacets(before: AgentObservation, after: AgentObservation): FacetName[] {
  return (Object.keys(before.facets) as FacetName[]).filter(
    (name) => before.facets[name].digest !== after.facets[name]?.digest,
  );
}
