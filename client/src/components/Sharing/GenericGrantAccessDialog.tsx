import React, { useState, useEffect } from 'react';
import { Link, CopyCheck } from 'lucide';
import { Share2Icon, Users, UserCheck, AlertCircle } from 'lucide-react';
import { AccessRoleIds, PrincipalType, ResourceType, SystemRoles } from 'librechat-data-provider';
import {
  Alert,
  Label,
  Button,
  Spinner,
  Skeleton,
  OGDialog,
  MorphIcon,
  OGDialogHeader,
  OGDialogFooter,
  OGDialogTitle,
  OGDialogDescription,
  OGDialogContent,
  OGDialogTrigger,
  TooltipAnchor,
  useToastContext,
} from '@librechat/client';
import type { TPrincipal } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import {
  usePeoplePickerPermissions,
  useResourcePermissionState,
  useShareOfferMode,
  useCopyToClipboard,
  useCanSharePublic,
  useAuthContext,
  useLocalize,
} from '~/hooks';
import {
  withoutRoles,
  principalKey,
  isOfferEditable,
  dedupeNewShares,
  computeShareChanges,
  computeOfferChanges,
} from './shareChanges';
import UnifiedPeopleSearch from './PeoplePicker/UnifiedPeopleSearch';
import PeoplePickerAdminSettings from './PeoplePickerAdminSettings';
import PublicSharingToggle from './PublicSharingToggle';
import { SelectedPrincipalsList } from './PeoplePicker';
import { permissionsFailureKey } from './errors';
import { cn } from '~/utils';

export default function GenericGrantAccessDialog({
  resourceName,
  resourceDbId,
  resourceId,
  resourceType,
  onGrantAccess,
  disabled = false,
  buttonClassName,
  children,
}: {
  resourceDbId?: string | null;
  resourceId?: string | null;
  resourceName?: string;
  resourceType: ResourceType;
  onGrantAccess?: (shares: TPrincipal[], isPublic: boolean, publicRole?: AccessRoleIds) => void;
  disabled?: boolean;
  buttonClassName?: string;
  children?: React.ReactNode;
}) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const { showToast } = useToastContext();
  const [isCopying, setIsCopying] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const peopleSectionId = React.useId();
  const ownerErrorId = React.useId();
  /**
   * While share offers are on, agents and prompts are shared by consent: adding a user sends an
   * offer, removing an offer recipient revokes it, and direct user access granted before is
   * read-only. Groups are direct grants by design, so existing group rows stay editable. Public
   * sharing has no offer: while offers are on, on every catalog resource (MCP servers and skills
   * included) only an ADMIN (with the role's SHARE_PUBLIC) keeps the toggle, which the server
   * enforces too; anyone else sees an existing public grant read-only.
   */
  const shareOffers = useShareOfferMode(resourceType, resourceDbId);
  const offerMode = shareOffers.enabled;
  const isAdmin = user?.role === SystemRoles.ADMIN;
  const canSharePublic =
    useCanSharePublic(resourceType) && (!shareOffers.publicAdminOnly || isAdmin);
  const canEditAgentInsights = resourceType === ResourceType.AGENT && isAdmin && !offerMode;
  const { hasPeoplePickerAccess, peoplePickerTypeFilter } = usePeoplePickerPermissions();
  const canManagePrincipals = hasPeoplePickerAccess || canEditAgentInsights;
  const canOfferToUsers =
    peoplePickerTypeFilter == null ||
    peoplePickerTypeFilter.length === 0 ||
    peoplePickerTypeFilter.includes(PrincipalType.USER);
  /**
   * In offer mode people are invited by consent, but groups are direct grants (the
   * share policy passes group-only updates), so the picker keeps offering groups
   * alongside users and the save path applies them through the permission update.
   */
  /**
   * A whole-role grant reaches everyone with that role, so while only an ADMIN may share a
   * resource publicly the server refuses it from anyone else (PUBLIC_SHARE_ADMIN_ONLY); the
   * picker stops offering roles instead of letting the save fail. An existing role grant is
   * read-only too: the server would refuse a level change but accept a removal, which would cut
   * the whole role off a grant an admin made.
   */
  const rolesAdminOnly = shareOffers.publicAdminOnly && !isAdmin;
  const peopleOnlyFilter = rolesAdminOnly ? withoutRoles(peoplePickerTypeFilter) : null;
  let searchTypeFilter: typeof peoplePickerTypeFilter = peopleOnlyFilter ?? peoplePickerTypeFilter;
  if (offerMode) {
    const offerTypes: Array<PrincipalType.USER | PrincipalType.GROUP> = [
      PrincipalType.USER,
      PrincipalType.GROUP,
    ];
    searchTypeFilter = offerTypes.filter(
      (type) => peoplePickerTypeFilter == null || peoplePickerTypeFilter.includes(type),
    );
  }
  /** Roles were the only type this person could search: nothing is left to offer. */
  const onlyRolesLeft = peopleOnlyFilter != null && peopleOnlyFilter.length === 0;
  const canSearchPeople = offerMode ? canOfferToUsers : !onlyRolesLeft;

  /** User can use the dialog if they can manage principals or share publicly. */
  const canUseShareDialog = canManagePrincipals || canSharePublic;

  const {
    config,
    permissionsData,
    isLoadingPermissions,
    isFetchingPermissions,
    permissionsError,
    refetchPermissions,
    updatePermissionsMutation,
    currentShares,
    currentIsPublic,
    currentPublicRole,
    isPublic,
    setIsPublic,
    publicRole,
    setPublicRole,
  } = useResourcePermissionState(resourceType, resourceDbId, isModalOpen);

  /** State for unified list of all shares (existing + newly added) */
  const [allShares, setAllShares] = useState<TPrincipal[]>([]);
  const [hasChanges, setHasChanges] = useState(false);
  const [defaultPermissionId, setDefaultPermissionId] = useState<AccessRoleIds | undefined>(
    config?.defaultViewerRoleId,
  );

  // Sync all shares with current shares when modal opens, marking existing vs new
  useEffect(() => {
    if (permissionsData && isModalOpen) {
      const shares = permissionsData.principals || [];
      setAllShares(shares.map((share) => ({ ...share, isExisting: true })));
      setHasChanges(false);
    }
  }, [permissionsData, isModalOpen]);

  const resourceUrl = config?.getResourceUrl ? config?.getResourceUrl(resourceId || '') : '';
  const copyResourceUrl = useCopyToClipboard({ text: resourceUrl });

  if (!resourceDbId) {
    return null;
  }

  // Don't render if user has no useful sharing permissions
  if (!canUseShareDialog) {
    return null;
  }

  if (!config) {
    console.error(`Unsupported resource type: ${resourceType}`);
    return null;
  }

  // Handler for adding users from search (immediate add to unified list)
  const handleAddFromSearch = (newShares: TPrincipal[]) => {
    const sharesToAdd = dedupeNewShares(allShares, newShares);
    if (!sharesToAdd.length) {
      return;
    }

    const sharesWithDefaults = sharesToAdd.map((share) => ({
      ...share,
      accessRoleId: defaultPermissionId || config?.defaultViewerRoleId,
      ...(canEditAgentInsights ? { viewInsights: false } : {}),
      isExisting: false, // Mark as newly added
    }));

    setAllShares((prev) => [...prev, ...sharesWithDefaults]);
    setHasChanges(true);
  };

  // Handler for removing individual shares
  const handleRemoveShare = (shareKey: string) => {
    setAllShares(allShares.filter((share) => principalKey(share) !== shareKey));
    setHasChanges(true);
  };

  // Handler for changing individual share permissions
  const handleRoleChange = (shareKey: string, newRole: string) => {
    setAllShares(
      allShares.map((share) =>
        principalKey(share) === shareKey
          ? { ...share, accessRoleId: newRole as AccessRoleIds }
          : share,
      ),
    );
    setHasChanges(true);
  };

  const handleInsightsChange = (shareKey: string, viewInsights: boolean) => {
    setAllShares(
      allShares.map((share) =>
        principalKey(share) === shareKey ? { ...share, viewInsights } : share,
      ),
    );
    setHasChanges(true);
  };

  // Handler for public access toggle
  const handlePublicToggle = (isPublicValue: boolean) => {
    setIsPublic(isPublicValue);
    setHasChanges(true);
    if (!isPublicValue) {
      setPublicRole(config?.defaultViewerRoleId);
    }
  };

  // Handler for public role change
  const handlePublicRoleChange = (role: string) => {
    setPublicRole(role as AccessRoleIds);
    setHasChanges(true);
  };

  /** The public fields of a permission update, present only when the draft changed them. */
  const getPublicUpdate = () => {
    const publicChanged = isPublic !== currentIsPublic;
    const publicRoleChanged = isPublic && publicRole !== currentPublicRole;
    if (!canSharePublic || (!publicChanged && !publicRoleChanged)) {
      return {};
    }
    return isPublic ? { public: true, publicAccessRoleId: publicRole } : { public: false };
  };

  const handleOfferSave = async () => {
    const changes = computeOfferChanges(currentShares, allShares);
    /**
     * Groups are direct grants: their role edits and removals go through the legacy
     * permission update, which the share policy lets through for group-only lists, and an
     * admin's public change rides the same update. Both
     * change sets are snapshotted up front, so a mid-save permissions refetch that
     * replaces the draft cannot drop either half of a mixed save.
     */
    const groupChanges = computeShareChanges(
      currentShares.filter((share) => share.type === PrincipalType.GROUP),
      allShares.filter((share) => share.type === PrincipalType.GROUP),
    );
    const publicUpdate = getPublicUpdate();
    const hasOfferChanges = changes.send.length > 0 || changes.revoke.length > 0;
    const hasDirectChanges =
      groupChanges.updated.length > 0 ||
      groupChanges.removed.length > 0 ||
      publicUpdate.public !== undefined;
    if (!hasOfferChanges && !hasDirectChanges) {
      setHasChanges(false);
      return;
    }
    if (hasDirectChanges) {
      try {
        await updatePermissionsMutation.mutateAsync({
          resourceType,
          resourceId: resourceDbId,
          data: { updated: groupChanges.updated, removed: groupChanges.removed, ...publicUpdate },
        });
      } catch (error) {
        console.error('Error applying direct permission changes (groups and public):', error);
        showToast({ message: localize(permissionsFailureKey(error)), status: 'error' });
        return;
      }
    }
    if (hasOfferChanges) {
      const result = await shareOffers.save(changes);
      if (result.failures.length > 0) {
        /** Name who failed: the dialog reloads from the server and drops the draft. */
        const names = result.failures.map((failure) => failure.name).join(', ');
        showToast({
          message: result.failures.every((failure) => failure.code === 'RECIPIENT_NOT_ALLOWED')
            ? localize('com_ui_share_offer_recipient_not_allowed_var', { 0: names })
            : localize('com_ui_share_offers_partial_var', { 0: names }),
          status: 'error',
        });
        return;
      }
    }
    let successMessage: TranslationKeys = 'com_ui_permissions_updated_success';
    if (hasOfferChanges) {
      successMessage =
        changes.send.length > 0 ? 'com_ui_share_offers_sent' : 'com_ui_share_offers_revoked';
    }
    showToast({ message: localize(successMessage), status: 'success' });
    setHasChanges(false);
  };

  // Save all changes (unified save handler)
  const handleSave = async () => {
    if (offerMode) {
      return handleOfferSave();
    }
    if (!allShares.length && !isPublic && !hasChanges) {
      return;
    }

    try {
      // Diff persisted shares against the working list. Keyed by stable `id`
      // (falling back to idOnTheSource) so the same principal is never simultaneously
      // granted and revoked — see computeShareChanges.
      const { updated, removed } = computeShareChanges(currentShares, allShares);

      await updatePermissionsMutation.mutateAsync({
        resourceType,
        resourceId: resourceDbId,
        data: { updated, removed, ...getPublicUpdate() },
      });

      if (onGrantAccess) {
        onGrantAccess(allShares, isPublic, publicRole);
      }

      showToast({
        message: localize('com_ui_permissions_updated_success'),
        status: 'success',
      });

      setHasChanges(false);
    } catch (error) {
      console.error('Error updating permissions:', error);
      showToast({ message: localize(permissionsFailureKey(error)), status: 'error' });
    }
  };

  const resetDraft = () => {
    const shares = permissionsData?.principals || [];
    setAllShares(shares.map((share) => ({ ...share, isExisting: true })));
    setDefaultPermissionId(config?.defaultViewerRoleId);
    setIsPublic(currentIsPublic);
    setPublicRole(currentPublicRole || config?.defaultViewerRoleId || '');
    setHasChanges(false);
  };

  const handleModalOpenChange = (open: boolean) => {
    if (!open) {
      resetDraft();
    }
    setIsModalOpen(open);
  };

  // Validation and calculated values
  const totalCurrentShares = currentShares.length + (currentIsPublic ? 1 : 0);

  // Check if there's at least one owner (user, group, or public with owner role). In offer mode
  // direct user rows are locked and offers never carry the owner role, so this only binds for
  // the editable group rows.
  const hasAtLeastOneOwner =
    allShares.some((share) => share.accessRoleId === config?.defaultOwnerRoleId) ||
    (isPublic && publicRole === config?.defaultOwnerRoleId);

  // Check if there are any changes to save
  const hasPublicChanges = isPublic !== currentIsPublic || publicRole !== currentPublicRole;
  const submitButtonActive = hasChanges || hasPublicChanges;

  // On permissions load failure, keep a compact trigger-sized button so the layout holds,
  // surfacing the error (and a retry on click) through a tooltip.
  if (permissionsError) {
    return (
      <TooltipAnchor
        description={localize('com_ui_permissions_failed_load')}
        render={
          <Button
            size="sm"
            variant="outline"
            type="button"
            disabled={disabled}
            onClick={() => refetchPermissions()}
            aria-label={localize('com_ui_permissions_failed_load')}
            className={cn('h-9', buttonClassName)}
          >
            <div className="flex min-w-[32px] items-center justify-center text-text-destructive">
              <span className="flex h-6 w-6 items-center justify-center">
                {isFetchingPermissions ? (
                  <Spinner className="h-4 w-4" />
                ) : (
                  <AlertCircle className="icon-md h-4 w-4" aria-hidden="true" />
                )}
              </span>
            </div>
          </Button>
        }
      />
    );
  }

  const TriggerComponent = children ? (
    children
  ) : (
    <Button
      size="sm"
      variant="outline"
      aria-label={localize('com_ui_share_var', {
        0: config?.getShareMessage(resourceName),
      })}
      type="button"
      disabled={disabled}
      className={cn('h-9', buttonClassName)}
    >
      <div className="flex min-w-[32px] items-center justify-center gap-2 text-status-info">
        <span className="flex h-6 w-6 items-center justify-center">
          <Share2Icon className="icon-md h-4 w-4" />
        </span>
        {totalCurrentShares > 0 && (
          <Label className="cursor-pointer text-sm font-medium text-text-secondary">
            {totalCurrentShares}
          </Label>
        )}
      </div>
    </Button>
  );

  return (
    <OGDialog open={isModalOpen} onOpenChange={handleModalOpenChange} modal>
      <OGDialogTrigger asChild>{TriggerComponent}</OGDialogTrigger>
      <OGDialogContent className="flex max-h-[90dvh] w-11/12 max-w-5xl flex-col gap-0 overflow-hidden p-0">
        <OGDialogHeader className="shrink-0 px-5 py-5 pr-14 text-left sm:px-6">
          <div className="flex items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border-light bg-surface-secondary text-text-secondary">
              <Users className="size-5" aria-hidden="true" />
            </div>
            <div className="min-w-0 space-y-1">
              <OGDialogTitle className="truncate text-xl leading-7">
                {localize('com_ui_share_var', {
                  0: config?.getShareMessage(resourceName),
                })}
              </OGDialogTitle>
              <OGDialogDescription className="sr-only">
                {localize('com_ui_share_access_description')}
              </OGDialogDescription>
            </div>
          </div>
        </OGDialogHeader>

        <div
          className="min-h-0 flex-1 overflow-y-auto px-5 py-3 sm:px-6 sm:py-4"
          aria-busy={isLoadingPermissions}
        >
          {canManagePrincipals && (
            <section aria-labelledby={peopleSectionId} className="w-full min-w-0">
              <div className="flex items-center justify-between gap-3 px-1 pb-3">
                <h3
                  id={peopleSectionId}
                  className="flex min-w-0 items-center gap-2 text-sm font-semibold text-text-primary"
                >
                  <UserCheck className="size-4 shrink-0 text-text-secondary" aria-hidden="true" />
                  <span className="truncate">{localize('com_ui_user_group_permissions')}</span>
                </h3>
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-tertiary text-xs font-medium text-text-secondary">
                  {allShares.length}
                </span>
              </div>

              <div className="w-full space-y-3">
                {isLoadingPermissions ? (
                  <div className="space-y-2" aria-live="polite">
                    <span className="sr-only">{localize('com_ui_loading')}</span>
                    <Skeleton className="h-10 w-full rounded-lg" />
                    <Skeleton className="h-[62px] w-full rounded-xl" />
                    <Skeleton className="h-[62px] w-full rounded-xl" />
                  </div>
                ) : (
                  <>
                    {canSearchPeople && (
                      <UnifiedPeopleSearch
                        onAddPeople={handleAddFromSearch}
                        label={localize('com_ui_search_people_placeholder')}
                        placeholder={localize('com_ui_search_people_placeholder')}
                        typeFilter={searchTypeFilter}
                        excludeIds={allShares.map((s) => s.idOnTheSource)}
                      />
                    )}

                    {offerMode && canSearchPeople && (
                      <p
                        className="px-1 text-xs text-text-secondary"
                        data-testid="share-offer-hint"
                      >
                        {localize('com_ui_share_offer_mode_hint')}{' '}
                        {localize('com_ui_share_offer_groups_direct')}
                      </p>
                    )}

                    {offerMode && !canSearchPeople && (
                      <Alert variant="info" role="note" data-testid="share-offer-no-users">
                        {localize('com_ui_share_offer_no_user_search')}
                      </Alert>
                    )}

                    {!hasAtLeastOneOwner && hasChanges && (
                      <Alert id={ownerErrorId} variant="error">
                        {localize('com_ui_at_least_one_owner_required')}
                      </Alert>
                    )}

                    {allShares.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-border-medium px-5 py-8 text-center">
                        <div className="mx-auto flex size-10 items-center justify-center rounded-full bg-surface-tertiary text-text-secondary">
                          <Users className="size-5" aria-hidden="true" />
                        </div>
                        <p className="mt-3 text-sm font-medium text-text-primary">
                          {localize('com_ui_no_individual_resource_access')}
                        </p>
                        {canSearchPeople && (
                          <p className="mt-1 text-xs text-text-secondary">
                            {localize('com_ui_search_above_to_add_people')}
                          </p>
                        )}
                      </div>
                    ) : (
                      <SelectedPrincipalsList
                        principles={allShares}
                        onRemoveHandler={handleRemoveShare}
                        resourceType={resourceType}
                        onRoleChange={(id, newRole) => handleRoleChange(id, newRole)}
                        showInsightsAccess={canEditAgentInsights}
                        onInsightsAccessChange={handleInsightsChange}
                        isLocked={
                          offerMode
                            ? (share) =>
                                share.type !== PrincipalType.GROUP && !isOfferEditable(share)
                            : rolesAdminOnly
                              ? (share) => share.type === PrincipalType.ROLE
                              : undefined
                        }
                        excludeOwnerRole={offerMode}
                        includeInsightsRole={offerMode && isAdmin}
                      />
                    )}
                  </>
                )}
              </div>

              {canSharePublic && (
                <div className="mt-4 border-t border-border-light pt-4">
                  <PublicSharingToggle
                    isPublic={isPublic}
                    publicRole={publicRole}
                    onPublicToggle={handlePublicToggle}
                    onPublicRoleChange={handlePublicRoleChange}
                    resourceType={resourceType}
                  />
                </div>
              )}

              {shareOffers.publicAdminOnly && currentIsPublic && !canSharePublic && (
                <div className="mt-4 border-t border-border-light pt-4">
                  <Alert variant="info" role="note" data-testid="share-public-direct-access">
                    {localize('com_ui_share_public_direct_access')}
                  </Alert>
                </div>
              )}
            </section>
          )}

          {canSharePublic && !canManagePrincipals && (
            <section className="w-full">
              <PublicSharingToggle
                isPublic={isPublic}
                publicRole={publicRole}
                onPublicToggle={handlePublicToggle}
                onPublicRoleChange={handlePublicRoleChange}
                resourceType={resourceType}
              />
            </section>
          )}
        </div>

        <OGDialogFooter className="shrink-0 gap-3 bg-transparent px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:space-x-0 sm:px-6">
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <PeoplePickerAdminSettings />
            {resourceId && resourceUrl && (
              <TooltipAnchor
                description={
                  isCopying ? config?.getCopyUrlMessage() : localize('com_ui_copy_url_to_clipboard')
                }
                render={
                  <Button
                    variant="outline"
                    onClick={() => {
                      if (isCopying) return;
                      if (!copyResourceUrl(setIsCopying)) return;
                      showToast({
                        message: localize('com_ui_agent_url_copied'),
                        status: 'success',
                      });
                    }}
                    disabled={isCopying}
                    className={cn('shrink-0 gap-2', isCopying ? 'cursor-default' : '')}
                    aria-label={localize('com_ui_copy_url_to_clipboard')}
                  >
                    <MorphIcon icon={isCopying ? CopyCheck : Link} className="size-4" />
                    {isCopying
                      ? config?.getCopyUrlMessage()
                      : localize('com_ui_copy_url_to_clipboard')}
                  </Button>
                }
              />
            )}
          </div>
          <Button
            variant="submit"
            onClick={handleSave}
            disabled={
              updatePermissionsMutation.isLoading ||
              shareOffers.isSaving ||
              !submitButtonActive ||
              (hasChanges && !hasAtLeastOneOwner)
            }
            className="w-full sm:w-auto"
            aria-label={localize('com_ui_save')}
            aria-describedby={hasChanges && !hasAtLeastOneOwner ? ownerErrorId : undefined}
          >
            {updatePermissionsMutation.isLoading || shareOffers.isSaving ? (
              <div className="flex items-center gap-2">
                <Spinner className="size-4" />
                {localize('com_ui_saving')}
              </div>
            ) : (
              localize('com_ui_save')
            )}
          </Button>
        </OGDialogFooter>
      </OGDialogContent>
    </OGDialog>
  );
}
