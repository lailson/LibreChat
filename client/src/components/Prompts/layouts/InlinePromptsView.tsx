import { useCallback } from 'react';
import { useParams, useNavigate, useLocation, Navigate } from 'react-router-dom';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import DashBreadcrumb from '~/routes/Layouts/DashBreadcrumb';
import { DashboardContext } from '~/Providers';
import { useHasAccess, usePreviousLocationPath } from '~/hooks';
import EmptyPromptPreview from '../display/EmptyPromptPreview';
import CreatePromptForm from '../forms/CreatePromptForm';
import PromptForm from '../forms/PromptForm';

export default function InlinePromptsView() {
  const { promptId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const isNew = promptId === undefined;
  const prevLocationPath = usePreviousLocationPath();

  const hasAccess = useHasAccess({
    permissionType: PermissionTypes.PROMPTS,
    permission: Permissions.USE,
  });

  const hasCreateAccess = useHasAccess({
    permissionType: PermissionTypes.PROMPTS,
    permission: Permissions.CREATE,
  });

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
