import {
  Permissions,
  PermissionTypes,
  isEphemeralAgentId,
  isAssistantsEndpoint,
  isFileSearchAllowedForAgent,
} from 'librechat-data-provider';
import useAgentCapabilities from '~/hooks/Agents/useAgentCapabilities';
import useGetAgentsConfig from '~/hooks/Agents/useGetAgentsConfig';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useGetStartupConfig } from '~/data-provider';

/**
 * Whether to offer file search for this agent: the `file_search` capability, the
 * `FILE_SEARCH` grant and `interface.chatFileSearch`, through the rule the server
 * applies. Only for deciding what to offer — the server is the boundary and refuses
 * on its own.
 *
 * `undefined` means "not known yet": while the endpoints config (the capability) is
 * loading, or, for an ephemeral agent, while the startup config is loading or failed. Callers hide offers then, but must not change stored
 * state on it. Assistants conversations are outside the rule.
 */
export default function useFileSearchAvailable(
  agentId?: string | null,
  endpoint?: string | null,
): boolean | undefined {
  const { data: startupConfig } = useGetStartupConfig();
  const { agentsConfig, endpointsConfig } = useGetAgentsConfig();
  const { fileSearchEnabled } = useAgentCapabilities(agentsConfig?.capabilities ?? []);
  const canUseFileSearch = useHasAccess({
    permissionType: PermissionTypes.FILE_SEARCH,
    permission: Permissions.USE,
  });

  if (isAssistantsEndpoint(endpoint)) {
    return true;
  }
  /** The capability is not known until the endpoints config loads; no default stands in. */
  if (endpointsConfig == null) {
    return undefined;
  }
  if (!fileSearchEnabled || !canUseFileSearch) {
    return false;
  }
  if (!isEphemeralAgentId(agentId)) {
    return true;
  }
  if (startupConfig == null) {
    return undefined;
  }
  return isFileSearchAllowedForAgent(agentId, startupConfig.interface);
}
