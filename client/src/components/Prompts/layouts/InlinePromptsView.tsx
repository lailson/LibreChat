import { useCallback, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { PermissionTypes, Permissions, QueryKeys } from 'librechat-data-provider';
import { useParams, useNavigate, useLocation, Navigate } from 'react-router-dom';
import { useHasAccess, usePreviousLocationPath } from '~/hooks';
import DashBreadcrumb from '~/routes/Layouts/DashBreadcrumb';
import { DashboardContext } from '~/Providers';
import store from '~/store';
import EmptyPromptPreview from '../display/EmptyPromptPreview';
import CreatePromptForm from '../forms/CreatePromptForm';
import PromptForm from '../forms/PromptForm';

export default function InlinePromptsView() {
  const { promptId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const isNew = promptId === undefined;
  const prevLocationPath = usePreviousLocationPath();
  const queryClient = useQueryClient();
  const clearConvoState = store.useClearConvoState();

  const hasAccess = useHasAccess({
    permissionType: PermissionTypes.PROMPTS,
    permission: Permissions.USE,
  });

  const hasCreateAccess = useHasAccess({
    permissionType: PermissionTypes.PROMPTS,
    permission: Permissions.CREATE,
  });

  useEffect(() => {
    queryClient.removeQueries([QueryKeys.messages, 'new']);
    clearConvoState();
  }, [queryClient, clearConvoState]);

  const handleCreateSuccess = useCallback(
    (groupId: string) => {
      navigate(`/prompts/${groupId}`, { replace: true, state: location.state });
    },
    [navigate, location.state],
  );

  if (!hasAccess) {
    return <Navigate to="/c/new" replace />;
  }

  if (isNew && !hasCreateAccess) {
    return <EmptyPromptPreview />;
  }

  return (
    <DashboardContext.Provider value={{ prevLocationPath }}>
      <div className="flex h-full w-full flex-col overflow-y-auto bg-presentation">
        <DashBreadcrumb />
        {isNew ? (
          <CreatePromptForm onSuccess={handleCreateSuccess} />
        ) : (
          <PromptForm promptId={promptId} />
        )}
      </div>
    </DashboardContext.Provider>
  );
}
