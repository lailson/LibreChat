import { useCallback, useRef, useState } from 'react';
import { SystemRoles, ResourceType, PermissionBits } from 'librechat-data-provider';
import type { QueryObserverResult } from '@tanstack/react-query';
import type { Agent } from 'librechat-data-provider';
import { useGetAgentByIdQuery, useGetExpandedAgentByIdQuery } from '~/data-provider';
import { useResourcePermissions } from '~/hooks/useResourcePermissions';
import { getResponseStatus } from '~/utils/errors';
import { isEphemeralAgent } from '~/common';

/** Statuses that answer "you may not edit this agent", not a failure worth retrying. */
const REFUSED_STATUSES: ReadonlySet<number> = new Set([403, 404]);

type EditableAgent = {
  /** The read the editor's form is built from. */
  agentQuery: QueryObserverResult<Agent>;
  /** /expanded failed (server or network) and the form holds no response of it: the editor
   *  stays closed behind a retry. An editor already open keeps its form through a failed
   *  refresh. */
  expandedFailed: boolean;
  /** The agent's reads are still loading. */
  isPanelLoading: boolean;
  /** /expanded has loaded, and the form is being filled from it before the editor opens. */
  isFillingForm: boolean;
  /** An agent is being created, or the form holds the full agent of someone who may edit it. */
  canEditAgent: boolean;
  retryExpanded: () => void;
  /** AgentSelect reports each agent it filled the form with. */
  onFormFilled: (agent: Agent) => void;
};

/**
 * Picks the read the agent editor is built from. An existing agent is edited only from
 * GET /:id/expanded, never from the VIEW card of GET /:id: a form built from the card would
 * save the card over the agent's configuration (labschat#396). An administrator's capability
 * opens /expanded without an ACL entry, so the administrator loads it too, without waiting on
 * the ACL.
 *
 * The editor opens only once the form has been filled from a successful /expanded response.
 * Its fields then mount with the agent's values, instead of subscribing after a reset they
 * missed. A 403 or 404 closes it even over cached data: the cache is no longer a grant.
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
  const isAdmin = role === SystemRoles.ADMIN;
  const isExistingAgent = !!agentId && !isEphemeralAgent(agentId);
  const editsAgent = isExistingAgent && (isAdmin || hasPermission(PermissionBits.EDIT));

  const expandedAgentQuery = useGetExpandedAgentByIdQuery(agentId ?? '', {
    enabled: editsAgent && (isAdmin || !permissionsLoading),
  });

  const [filledAgentId, setFilledAgentId] = useState<string | null>(null);
  const [shownAgentId, setShownAgentId] = useState(agentId);
  if (shownAgentId !== agentId) {
    setShownAgentId(agentId);
    setFilledAgentId(null);
  }
  const hasExpanded = expandedAgentQuery.data != null;
  const expandedError = editsAgent && expandedAgentQuery.isError;
  const refused =
    expandedError && REFUSED_STATUSES.has(getResponseStatus(expandedAgentQuery.error) ?? 0);
  /** A refusal closes the editor: only a later successful response fills the form again. */
  if (refused && filledAgentId != null) {
    setFilledAgentId(null);
  }

  /** Only a successful response opens the editor; a cached one under an error does not. */
  const fillableRef = useRef(expandedAgentQuery.data);
  fillableRef.current = expandedAgentQuery.isSuccess ? expandedAgentQuery.data : undefined;
  const onFormFilled = useCallback((agent: Agent) => {
    if (agent === fillableRef.current) {
      setFilledAgentId(agent.id);
    }
  }, []);

  const agentQuery = editsAgent ? expandedAgentQuery : basicAgentQuery;
  const formFilled = filledAgentId != null && filledAgentId === agentId;
  const expandedFailed = expandedError && !refused && !formFilled;
  const isPanelLoading =
    agentQuery.isInitialLoading ||
    (isExistingAgent && (basicAgentQuery.isInitialLoading || permissionsLoading)) ||
    (editsAgent && !hasExpanded && !expandedError);

  return {
    agentQuery,
    expandedFailed,
    isPanelLoading,
    isFillingForm: editsAgent && hasExpanded && !expandedError && !formFilled,
    canEditAgent: !isExistingAgent || (editsAgent && hasExpanded && formFilled),
    retryExpanded: () => void expandedAgentQuery.refetch(),
    onFormFilled,
  };
}
