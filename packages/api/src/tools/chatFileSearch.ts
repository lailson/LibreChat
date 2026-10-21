import {
  Tools,
  EToolResources,
  AgentCapabilities,
  isMessageFileUpload,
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

export interface ChatFileSearchUploadParams {
  /** The resource the upload resolved to, after any promotion — not the one posted. */
  toolResource?: string | null;
  agentId?: string | null;
  /** `message_file` as posted: a chat attachment rather than an agent's own resource. */
  messageFile?: boolean | string | null;
  /** Tools of the agent `agentId` resolved to; absent when no record backs it. */
  agentTools?: string[] | null;
  interfaceConfig?: ChatFileSearchInterfaceConfig | null;
}

/**
 * Whether an agent upload may land on the file search resource. With chat file
 * search off it needs a saved agent, and a chat attachment additionally needs
 * that agent to have `file_search`: an attachment only requires VIEW access, so
 * naming any visible agent would otherwise reopen chat file search. A
 * non-attachment upload is the agent's own resource, already held to EDIT.
 */
export function isChatFileSearchUploadAllowed({
  toolResource,
  agentId,
  messageFile,
  agentTools,
  interfaceConfig,
}: ChatFileSearchUploadParams): boolean {
  if (toolResource !== EToolResources.file_search) {
    return true;
  }
  if (!isFileSearchAllowedForAgent(agentId, interfaceConfig)) {
    return false;
  }
  if (interfaceConfig?.chatFileSearch !== false || !isMessageFileUpload(messageFile)) {
    return true;
  }
  return agentTools?.includes(Tools.file_search) === true;
}

/** Refusal of a file search upload under `interface.chatFileSearch`; answered as 403. */
export class ChatFileSearchDisabledError extends Error {
  readonly userErrorStatusCode = 403;

  constructor() {
    super('File search is not available in this chat');
    this.name = 'ChatFileSearchDisabledError';
  }
}
