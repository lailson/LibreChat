import {
  Constants,
  Permissions,
  PermissionTypes,
  isFileSearchAllowedForAgent,
} from 'librechat-data-provider';
import type { TStartupConfig } from 'librechat-data-provider';
import type { UseQueryOptions } from '@tanstack/react-query';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useGetStartupConfig } from '~/data-provider';

/** Read while the startup config is missing, so an ephemeral chat fails closed. */
const chatFileSearchUnknown = { chatFileSearch: false };

/**
 * The startup config never refetches on its own (`staleTime: Infinity`), so a
 * failed `/api/config` would keep chat file search closed for the session. A
 * consumer mounting after a failure retries it instead; a loaded config is
 * left alone.
 */
const retryFailedStartupConfig: UseQueryOptions<TStartupConfig> = {
  refetchOnMount: (query) => query.state.status === 'error',
};

function useStartupInterface() {
  const { data: startupConfig } = useGetStartupConfig(retryFailedStartupConfig);
  return startupConfig?.interface;
}

/**
 * `interface.chatFileSearch` for one agent id, through the rule the server
 * applies. Saved agents always pass; an ephemeral agent (ordinary chat) passes
 * only once the startup config has loaded and does not turn it off. Loading
 * and a failed load both read as closed; a failed load is retried on mount.
 */
export function useChatFileSearchEnabled(agentId?: string | null): boolean {
  const interfaceConfig = useStartupInterface();
  return isFileSearchAllowedForAgent(agentId, interfaceConfig ?? chatFileSearchUnknown);
}

/**
 * Whether the loaded config explicitly closes chat file search. Unlike
 * `useChatFileSearchEnabled`, an unknown config is not "off" here: this drives
 * clearing a stored toggle, which must not happen just because a load is slow.
 */
export function useChatFileSearchTurnedOff(): boolean {
  const interfaceConfig = useStartupInterface();
  return (
    interfaceConfig != null &&
    !isFileSearchAllowedForAgent(Constants.EPHEMERAL_AGENT_ID, interfaceConfig)
  );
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
