import { logger } from '@librechat/data-schemas';
import { Tools, PermissionBits, ResourceType } from 'librechat-data-provider';
import type { IUser, SystemCapability } from '@librechat/data-schemas';
import { hasManageAgentsCapability } from './reads';

/**
 * Tools the chat input keys on to offer an upload target (file search, code). The VIEW card
 * of `GET /api/agents/:id` names only these: MCP, action and other tool IDs describe how the
 * agent is configured, which only a reader who may edit the agent is served.
 */
const AGENT_CARD_TOOLS: ReadonlySet<string> = new Set([Tools.file_search, Tools.execute_code]);

/** The agent's tools a VIEW-only reader may see, in stored order. */
export function projectAgentCardTools(tools: unknown): string[] {
  if (!Array.isArray(tools)) {
    return [];
  }
  return tools.filter(
    (tool): tool is string => typeof tool === 'string' && AGENT_CARD_TOOLS.has(tool),
  );
}

/**
 * Model parameters of the VIEW card: the chat reads these for any reader of the agent (Responses
 * API routing in the upload preflight, the context meter). Sampling settings, keys and anything
 * else stay with the full agent.
 */
export type AgentCardModelParameters = {
  useResponsesApi?: boolean;
  web_search?: boolean;
  maxContextTokens?: number;
  model?: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value != null && typeof value === 'object' && !Array.isArray(value);

/** The agent's model parameters a VIEW-only reader may see, each only when of its expected type. */
export function projectAgentCardModelParameters(parameters: unknown): AgentCardModelParameters {
  if (!isRecord(parameters)) {
    return {};
  }
  const { useResponsesApi, web_search, maxContextTokens, model } = parameters;
  const card: AgentCardModelParameters = {};
  if (typeof useResponsesApi === 'boolean') {
    card.useResponsesApi = useResponsesApi;
  }
  if (typeof web_search === 'boolean') {
    card.web_search = web_search;
  }
  if (
    typeof maxContextTokens === 'number' &&
    Number.isFinite(maxContextTokens) &&
    maxContextTokens > 0
  ) {
    card.maxContextTokens = maxContextTokens;
  }
  if (typeof model === 'string' && model.length > 0) {
    card.model = model;
  }
  return card;
}

/** ACL implementations may return either plain IDs or objects with a string representation. */
type ResourceId = string | { toString(): string };

export type AgentReadScopeDeps = {
  hasCapability: (user: IUser, capability: SystemCapability) => Promise<boolean>;
  checkPermission: (params: {
    userId: string;
    role?: string;
    resourceType: ResourceType;
    resourceId: ResourceId;
    requiredPermission: number;
  }) => Promise<boolean>;
};

/** EDIT on the agent's ACL, or `false` when the read fails: a failure must never widen the read. */
async function hasEditBit(
  user: IUser,
  resourceId: ResourceId,
  deps: AgentReadScopeDeps,
): Promise<boolean> {
  try {
    return await deps.checkPermission({
      userId: user.id,
      role: user.role,
      resourceType: ResourceType.AGENT,
      resourceId,
      requiredPermission: PermissionBits.EDIT,
    });
  } catch (error) {
    logger.warn(
      `[canReadFullAgent] ACL check failed, serving the card: ${(error as Error).message}`,
    );
    return false;
  }
}

/**
 * Whether `GET /api/agents/:id` serves the full agent rather than the VIEW card: the reader
 * may edit it, by EDIT on its ACL or by the agents capability that also opens
 * `GET /api/agents/:id/expanded`. `resourceId` is the ACL target the access middleware
 * resolved; a capability bypass resolves none. Both checks start together.
 */
export async function canReadFullAgent(
  user: IUser,
  resourceId: ResourceId | undefined,
  deps: AgentReadScopeDeps,
): Promise<boolean> {
  const editBit = resourceId != null ? hasEditBit(user, resourceId, deps) : Promise.resolve(false);
  if (await hasManageAgentsCapability(user, deps)) {
    return true;
  }
  return editBit;
}
