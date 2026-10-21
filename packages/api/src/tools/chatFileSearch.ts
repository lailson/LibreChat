import {
  Tools,
  EToolResources,
  AgentCapabilities,
  isMessageFileUpload,
  isAssistantsEndpoint,
  isFileSearchAllowedForAgent,
} from 'librechat-data-provider';
import type { TInterfaceConfig } from 'librechat-data-provider';

/**
 * `interface.chatFileSearch` separates file search in ordinary chat from file
 * search on saved agents, which share the `FILE_SEARCH` role grant and the
 * `file_search` capability. The rule itself is `isFileSearchAllowedForAgent`,
 * shared with the client; this module applies it at the server's boundaries.
 * It only ever narrows: the capability and the role grant are still required.
 */
type ChatFileSearchInterfaceConfig = Pick<TInterfaceConfig, 'chatFileSearch'>;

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
  if (isFileSearchAllowedForAgent(agentId, interfaceConfig) || !capabilities.has(capability)) {
    return capabilities;
  }
  const narrowed = new Set(capabilities);
  narrowed.delete(capability);
  return narrowed;
}

/** The posted upload fields the rule reads, in the route's own `req.body` shape. */
export interface ChatFileSearchUploadMetadata {
  /** Assistants uploads name an assistant, never an agent, and are out of scope. */
  endpoint?: string | null;
  tool_resource?: string | null;
  agent_id?: string | null;
  /** A chat attachment rather than an agent's own resource. */
  message_file?: boolean | string | null;
}

export interface ChatFileSearchUploadParams {
  metadata: ChatFileSearchUploadMetadata;
  interfaceConfig?: ChatFileSearchInterfaceConfig | null;
}

/**
 * Config-only check for an upload to the file search resource, cheap enough to
 * run before anything reads the agent: with chat file search off, an agents
 * upload has to name a saved agent.
 */
export function isChatFileSearchUploadAllowed({
  metadata,
  interfaceConfig,
}: ChatFileSearchUploadParams): boolean {
  if (
    metadata.tool_resource !== EToolResources.file_search ||
    isAssistantsEndpoint(metadata.endpoint)
  ) {
    return true;
  }
  return isFileSearchAllowedForAgent(metadata.agent_id, interfaceConfig);
}

export interface ChatFileSearchAgentUploadParams extends ChatFileSearchUploadParams {
  /** Tools of the agent `agent_id` resolved to; absent when no record backs it. */
  agentTools?: string[] | null;
}

/**
 * The same check once the agent is read. A chat attachment naming a saved agent
 * only needs VIEW access, so naming any visible agent would reopen chat file
 * search; it is accepted only when that agent actually has `file_search`. A
 * non-attachment upload is the agent's own resource, already held to EDIT.
 */
export function isChatFileSearchAgentUploadAllowed({
  metadata,
  interfaceConfig,
  agentTools,
}: ChatFileSearchAgentUploadParams): boolean {
  if (!isChatFileSearchUploadAllowed({ metadata, interfaceConfig })) {
    return false;
  }
  /** Past the check above, an ephemeral agent only gets here with chat search on. */
  if (
    metadata.tool_resource !== EToolResources.file_search ||
    isAssistantsEndpoint(metadata.endpoint) ||
    interfaceConfig?.chatFileSearch !== false ||
    !isMessageFileUpload(metadata.message_file)
  ) {
    return true;
  }
  return agentTools?.includes(Tools.file_search) === true;
}
