import { Permissions, PermissionTypes } from 'librechat-data-provider';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useGetStartupConfig } from '~/data-provider';

/**
 * `interface.chatFileSearch`: whether ordinary chat (an ephemeral agent) may use
 * file search. Absent counts as on; saved agents are not affected either way.
 */
export function useChatFileSearchEnabled(): boolean {
  const { data: startupConfig } = useGetStartupConfig();
  return startupConfig?.interface?.chatFileSearch !== false;
}

/** File search in ordinary chat needs both the `FILE_SEARCH` grant and the interface flag. */
export default function useChatFileSearchAccess(): boolean {
  const chatFileSearchEnabled = useChatFileSearchEnabled();
  const canUseFileSearch = useHasAccess({
    permissionType: PermissionTypes.FILE_SEARCH,
    permission: Permissions.USE,
  });
  return chatFileSearchEnabled && canUseFileSearch;
}
