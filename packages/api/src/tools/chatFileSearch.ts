import { EToolResources, AgentCapabilities, isEphemeralAgentId } from 'librechat-data-provider';
import type { TInterfaceConfig } from 'librechat-data-provider';

/**
 * `interface.chatFileSearch` separates file search in ordinary chat from file
 * search on saved agents, which share the `FILE_SEARCH` role grant and the
 * `file_search` capability. It only ever narrows: `false` takes the capability
 * away from ephemeral agents and refuses their uploads, while saved agents and
 * the role grant are untouched.
 */
type ChatFileSearchInterfaceConfig = Pick<Partial<TInterfaceConfig>, 'chatFileSearch'>;

/** Absent or `true` keeps chat file search; only an explicit `false` turns it off. */
export function isChatFileSearchEnabled(
  interfaceConfig?: ChatFileSearchInterfaceConfig | null,
): boolean {
  return interfaceConfig?.chatFileSearch !== false;
}

export interface ApplyChatFileSearchPolicyParams {
  agentId?: string | null;
  interfaceConfig?: ChatFileSearchInterfaceConfig | null;
}

/**
 * Removes file search from an ephemeral agent's capabilities when chat file
 * search is off. Applied where every tool loader resolves capabilities, so it
 * holds whatever put `file_search` on the agent — the chat toggle, a model spec
 * or a skill. Returns the input set untouched otherwise.
 */
export function applyChatFileSearchPolicy(
  capabilities: Set<string>,
  { agentId, interfaceConfig }: ApplyChatFileSearchPolicyParams,
): Set<string> {
  const capability: string = AgentCapabilities.file_search;
  if (
    isChatFileSearchEnabled(interfaceConfig) ||
    !isEphemeralAgentId(agentId) ||
    !capabilities.has(capability)
  ) {
    return capabilities;
  }
  const narrowed = new Set(capabilities);
  narrowed.delete(capability);
  return narrowed;
}

export interface ChatFileSearchUploadParams {
  /** `tool_resource` as posted by the client. */
  toolResource?: string | null;
  /** `agent_id` as posted by the client. */
  agentId?: unknown;
  interfaceConfig?: ChatFileSearchInterfaceConfig | null;
}

/**
 * Whether an upload may target the file search resource. With chat file search
 * off, only an upload naming a saved agent may: the agent upload authorization
 * that runs first has already proven that agent exists and is visible.
 */
export function isChatFileSearchUploadAllowed({
  toolResource,
  agentId,
  interfaceConfig,
}: ChatFileSearchUploadParams): boolean {
  if (toolResource !== EToolResources.file_search || isChatFileSearchEnabled(interfaceConfig)) {
    return true;
  }
  return typeof agentId === 'string' && !isEphemeralAgentId(agentId);
}
