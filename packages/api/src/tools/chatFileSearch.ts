import {
  Tools,
  EToolResources,
  AgentCapabilities,
  isMessageFileUpload,
  isAssistantsEndpoint,
  isEphemeralAgentId,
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

/** The agent fields that decide whether it can reach file search. */
export interface ChatFileSearchAgent {
  id?: string | null;
  tools?: string[] | null;
  skills_enabled?: boolean | null;
}

/**
 * Whether an agent can reach `file_search` at all on a turn: listed among its
 * tools, or possibly added by a skill's `allowedTools`, which the tool loader
 * unions in per turn. A saved agent has skills only when its author enabled
 * them; an ephemeral one may get them from the chat toggle unless a model spec
 * turned them off. `false` means no source exists, so nothing needs resolving.
 */
export function agentMayReachFileSearch(agent?: ChatFileSearchAgent | null): boolean {
  if (agent?.tools?.includes(Tools.file_search) === true) {
    return true;
  }
  return isEphemeralAgentId(agent?.id)
    ? agent?.skills_enabled !== false
    : agent?.skills_enabled === true;
}

/** The posted fields the upload rule reads, in the route's own `req.body` shape. */
export interface ChatFileSearchUploadMetadata {
  endpoint?: string | null;
  agent_id?: string | null;
  /** A chat attachment rather than an agent's own resource. */
  message_file?: boolean | string | null;
}

export interface ChatFileSearchUploadParams {
  metadata: ChatFileSearchUploadMetadata;
  /** The destination resolved before content inspection, not only the posted one. */
  toolResource?: string | null;
  /** The record `agent_id` resolved to; absent when none backs it. */
  agent?: Pick<ChatFileSearchAgent, 'tools'> | null;
  interfaceConfig?: ChatFileSearchInterfaceConfig | null;
}

/**
 * Whether an upload may land on the file search resource. With chat file search
 * off it needs a saved agent, and a chat attachment additionally needs that agent
 * to list `file_search` among its tools: an attachment only requires VIEW access,
 * so naming any visible agent would otherwise reopen chat file search. A skill
 * that adds `file_search` still searches on its turn; it just does not receive
 * chat attachments as search files while the flag is off. A non-attachment
 * upload is the agent's own resource, already held to EDIT. Assistants uploads
 * name an assistant, never an agent, and are out of scope.
 */
export function isChatFileSearchUploadAllowed({
  metadata,
  toolResource,
  agent,
  interfaceConfig,
}: ChatFileSearchUploadParams): boolean {
  if (toolResource !== EToolResources.file_search || isAssistantsEndpoint(metadata.endpoint)) {
    return true;
  }
  if (!isFileSearchAllowedForAgent(metadata.agent_id, interfaceConfig)) {
    return false;
  }
  if (interfaceConfig?.chatFileSearch !== false || !isMessageFileUpload(metadata.message_file)) {
    return true;
  }
  return agent?.tools?.includes(Tools.file_search) === true;
}

/** Shown to the user as is; listed among the user-facing upload errors. */
export const CHAT_FILE_SEARCH_OFF_MESSAGE = 'File search is turned off for chat';

/** Refusal of a file search upload under `interface.chatFileSearch`; answered as 403. */
export class ChatFileSearchDisabledError extends Error {
  readonly userErrorStatusCode = 403;

  constructor() {
    super(CHAT_FILE_SEARCH_OFF_MESSAGE);
    this.name = 'ChatFileSearchDisabledError';
  }
}
