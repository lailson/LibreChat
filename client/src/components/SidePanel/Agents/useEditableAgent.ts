import { SystemRoles, ResourceType, PermissionBits } from 'librechat-data-provider';
import type { QueryObserverResult } from '@tanstack/react-query';
import type { Agent } from 'librechat-data-provider';
import { useGetAgentByIdQuery, useGetExpandedAgentByIdQuery } from '~/data-provider';
import { useResourcePermissions } from '~/hooks/useResourcePermissions';
import { isEphemeralAgent } from '~/common';

type EditableAgent = {
  /** The read the editor's form is built from. */
  agentQuery: QueryObserverResult<Agent>;
  /** /expanded failed for an agent the user may edit; the editor stays closed. */
  expandedFailed: boolean;
  isPanelLoading: boolean;
  /** An agent is being created, or the full agent has loaded for someone who may edit it. */
  canEditAgent: boolean;
  retryExpanded: () => void;
};

/**
 * Picks the read the agent editor is built from. An existing agent is edited only from
 * GET /:id/expanded, never from the VIEW card of GET /:id: a form built from the card would
 * save the card over the agent's configuration (labschat#396). An administrator's capability
 * opens /expanded without an ACL entry, so the administrator loads it too.
 */
export default function useEditableAgent(
  agentId: string | null | undefined,
  role: string | undefined,
): EditableAgent {
  const basicAgentQuery = useGetAgentByIdQuery(agentId);
  const resourceId = basicAgentQuery.data?._id || '';
  const { hasPermission, isLoading: permissionsQueryLoading } = useResourcePermissions(
    ResourceType.AGENT,
    resourceId,
  );
  /** Without a resource id the permissions query is disabled, which React Query reports as
   *  loading forever: an agent that failed to load must not hold the panel on a skeleton. */
  const permissionsLoading = !!resourceId && permissionsQueryLoading;
  const isExistingAgent = !!agentId && !isEphemeralAgent(agentId);
  const editsAgent =
    isExistingAgent && (hasPermission(PermissionBits.EDIT) || role === SystemRoles.ADMIN);

  const expandedAgentQuery = useGetExpandedAgentByIdQuery(agentId ?? '', {
    enabled: editsAgent && !permissionsLoading,
  });

  const agentQuery = editsAgent ? expandedAgentQuery : basicAgentQuery;
  const hasExpanded = expandedAgentQuery.data != null;
  const expandedFailed = editsAgent && expandedAgentQuery.isError && !hasExpanded;
  const isPanelLoading =
    agentQuery.isInitialLoading ||
    (isExistingAgent && (basicAgentQuery.isInitialLoading || permissionsLoading)) ||
    (editsAgent && !hasExpanded && !expandedFailed);

  return {
    agentQuery,
    expandedFailed,
    isPanelLoading,
    canEditAgent: !isExistingAgent || (editsAgent && hasExpanded),
    retryExpanded: () => void expandedAgentQuery.refetch(),
  };
}
