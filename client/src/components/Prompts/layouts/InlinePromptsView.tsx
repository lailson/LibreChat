import { useCallback, useEffect, useState } from 'react';
import { useParams, useNavigate, Navigate } from 'react-router-dom';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import { usePreviousLocation } from '~/hooks';
import { DashboardContext } from '~/Providers';
import DashBreadcrumb from '~/routes/Layouts/DashBreadcrumb';
import EmptyPromptPreview from '../display/EmptyPromptPreview';
import CreatePromptForm from '../forms/CreatePromptForm';
import { useHasAccess } from '~/hooks';
import PromptForm from '../forms/PromptForm';

export default function InlinePromptsView() {
  const { promptId } = useParams();
  const navigate = useNavigate();
  const isNew = promptId === undefined;
  const prevLocationRef = usePreviousLocation();
  const [prevLocationPath, setPrevLocationPath] = useState('');

  useEffect(() => {
    setPrevLocationPath(prevLocationRef.current?.pathname || '');
  }, [prevLocationRef]);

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
      navigate(`/prompts/${groupId}`, { replace: true });
    },
    [navigate],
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
