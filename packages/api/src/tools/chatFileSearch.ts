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
 * search is off. Applies only to an agent id that is present and ephemeral. Applied where every tool loader resolves capabilities, so it
 * holds whatever put `file_search` on the agent — the chat toggle, a model spec
 * or a skill. Returns the input set untouched otherwise.
 */
export function applyChatFileSearchPolicy(
  capabilities: Set<string>,
  { agentId, interfaceConfig }: ApplyChatFileSearchPolicyParams,
): Set<string> {
  const capability: string = AgentCapabilities.file_search;
  /** Only an id known to be ephemeral is ordinary chat; a missing id is unknown, not chat. */
  if (
    !agentId ||
    isFileSearchAllowedForAgent(agentId, interfaceConfig) ||
    !capabilities.has(capability)
  ) {
    return capabilities;
  }
  const narrowed = new Set(capabilities);
  narrowed.delete(capability);
  return narrowed;
}

/** The agent fields, as the tool loaders receive them, that decide whether it can reach file search. */
export interface ChatFileSearchAgent {
  /** The tools loaded this run, skill-primed extras included. */
  tools?: string[] | null;
  /** Skills are in scope for this agent this run (set by `initializeAgent`). */
  skillsActive?: boolean | null;
}

/**
 * Whether an agent can reach `file_search` at all this run: among the tools being
 * loaded (which already include the extras of primed skills), or possibly added at
 * execution by a skill in scope. `false` means no source exists, so nothing needs
 * resolving — ordinary chat without tools or skills pays nothing.
 */
export function agentMayReachFileSearch(agent?: ChatFileSearchAgent | null): boolean {
  return agent?.tools?.includes(Tools.file_search) === true || agent?.skillsActive === true;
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

/** Stable code for the refusal; the client localizes it (en, pt-BR) with a fallback. */
export const CHAT_FILE_SEARCH_DISABLED_CODE = 'com_error_files_chat_file_search_disabled';

/** Refusal of a file search upload under `interface.chatFileSearch`; answered as 403. */
export class ChatFileSearchDisabledError extends Error {
  readonly userErrorStatusCode = 403;

  constructor() {
    super(CHAT_FILE_SEARCH_DISABLED_CODE);
    this.name = 'ChatFileSearchDisabledError';
  }
}
