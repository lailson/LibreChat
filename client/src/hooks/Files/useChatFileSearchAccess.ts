import {
  Constants,
  Permissions,
  PermissionTypes,
  isFileSearchAllowedForAgent,
} from 'librechat-data-provider';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useGetStartupConfig } from '~/data-provider';

/** Read while the startup config is missing, so an ephemeral chat fails closed. */
const chatFileSearchUnknown = { chatFileSearch: false };

/**
 * `interface.chatFileSearch` for one agent id, through the rule the server
 * applies. Saved agents always pass; an ephemeral agent (ordinary chat) passes
 * only once the startup config has loaded and does not turn it off.
 */
export function useChatFileSearchEnabled(agentId?: string | null): boolean {
  const { data: startupConfig } = useGetStartupConfig();
  return isFileSearchAllowedForAgent(agentId, startupConfig?.interface ?? chatFileSearchUnknown);
}

/** File search in ordinary chat needs both the `FILE_SEARCH` grant and the interface flag. */
export default function useChatFileSearchAccess(): boolean {
  const chatFileSearchEnabled = useChatFileSearchEnabled(Constants.EPHEMERAL_AGENT_ID);
  const canUseFileSearch = useHasAccess({
    permissionType: PermissionTypes.FILE_SEARCH,
    permission: Permissions.USE,
  });
  return chatFileSearchEnabled && canUseFileSearch;
}
