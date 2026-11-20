import React, { useState } from 'react';
import { Plus, Pencil, Trash2 } from 'lucide-react';
import { SystemRoles } from 'librechat-data-provider';
import type t from 'librechat-data-provider';
import {
  Button,
  FieldMessage,
  Input,
  Label,
  OGDialog,
  OGDialogTemplate,
  OGDialogTrigger,
  Spinner,
  Textarea,
  TooltipAnchor,
  useToastContext,
} from '@librechat/client';
import {
  useCreateAgentCategoryMutation,
  useDeleteAgentCategoryMutation,
  useUpdateAgentCategoryMutation,
} from '~/data-provider';
import { useAuthContext, useLocalize } from '~/hooks';
import { cn } from '~/utils';

type DialogMode = 'create' | 'edit' | 'delete';

/**
 * CategoryAdminControls — admin management of the Loja's tabs (TASK-346).
 *
 * Renders only for ADMINs (the routes double-check server-side). Creates a
 * tab (name + optional description), and edits/deletes the ACTIVE tab when
 * it is a custom one — built-in tabs carry i18n keys the platform owns. The
 * server refuses a duplicate name and a delete that still groups agents;
 * both messages surface in the toast, not the dialog.
 */
const CategoryAdminControls = ({
  activeCategory,
  className,
}: {
  activeCategory?: t.TMarketplaceCategory;
  className?: string;
}) => {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const { showToast } = useToastContext();
  const [mode, setMode] = useState<DialogMode | null>(null);
  const [label, setLabel] = useState('');
  const [description, setDescription] = useState('');
  const [touched, setTouched] = useState(false);

  const closeDialog = () => {
    setMode(null);
    setLabel('');
    setDescription('');
    setTouched(false);
  };

  const onSaved = (messageKey: string) => {
    closeDialog();
    showToast({ status: 'success', message: localize(messageKey) });
  };

  const createMutation = useCreateAgentCategoryMutation({
    onSuccess: () => onSaved('com_agents_tabs_created'),
    onError: (error) =>
      showToast({
        status: 'error',
        message: error?.message ?? localize('com_agents_tabs_save_failed'),
      }),
  });
  const updateMutation = useUpdateAgentCategoryMutation({
    onSuccess: () => onSaved('com_agents_tabs_updated'),
    onError: (error) =>
      showToast({
        status: 'error',
        message: error?.message ?? localize('com_agents_tabs_save_failed'),
      }),
  });
  const deleteMutation = useDeleteAgentCategoryMutation({
    onSuccess: () => onSaved('com_agents_tabs_deleted'),
    onError: (error) =>
      showToast({
        status: 'error',
        message: error?.message ?? localize('com_agents_tabs_save_failed'),
      }),
  });

  if (user?.role !== SystemRoles.ADMIN) {
    return null;
  }

  const busy = createMutation.isLoading || updateMutation.isLoading || deleteMutation.isLoading;
  const isCustom = activeCategory?.custom === true;
  const labelError = label.trim() ? null : 'com_agents_tabs_name_required';

  const openCreate = () => {
    setLabel('');
    setDescription('');
    setTouched(false);
    setMode('create');
  };

  const openEdit = () => {
    if (!activeCategory) {
      return;
    }
    setLabel(activeCategory.label ?? '');
    setDescription(activeCategory.description ?? '');
    setTouched(false);
    setMode('edit');
  };

  const handleSubmit = () => {
    setTouched(true);
    if (labelError) {
      return;
    }
    if (mode === 'create') {
      createMutation.mutate({ label: label.trim(), description: description.trim() });
    } else if (mode === 'edit' && activeCategory) {
      updateMutation.mutate({
        value: activeCategory.value,
        payload: { label: label.trim(), description: description.trim() },
      });
    }
  };

  const iconButton =
    'flex h-7 w-7 items-center justify-center rounded-lg border border-border-light bg-surface-secondary text-text-secondary hover:bg-surface-hover hover:text-text-primary';

  return (
    <div className={cn('flex items-center justify-center gap-1.5 pb-3', className)}>
      <TooltipAnchor description={localize('com_agents_tabs_new')}>
        <OGDialog
          open={mode === 'create'}
          onOpenChange={(open) => (open ? openCreate() : closeDialog())}
        >
          <OGDialogTrigger asChild>
            <button
              type="button"
              className={iconButton}
              aria-label={localize('com_agents_tabs_new')}
              data-testid="category-admin-new"
              onClick={openCreate}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
            </button>
          </OGDialogTrigger>
        </OGDialog>
      </TooltipAnchor>

      {isCustom && (
        <>
          <TooltipAnchor description={localize('com_agents_tabs_edit')}>
            <OGDialog
              open={mode === 'edit'}
              onOpenChange={(open) => (open ? openEdit() : closeDialog())}
            >
              <OGDialogTrigger asChild>
                <button
                  type="button"
                  className={iconButton}
                  aria-label={localize('com_agents_tabs_edit')}
                  data-testid="category-admin-edit"
                  onClick={openEdit}
                >
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                </button>
              </OGDialogTrigger>
            </OGDialog>
          </TooltipAnchor>

          <TooltipAnchor description={localize('com_agents_tabs_delete')}>
            <OGDialog
              open={mode === 'delete'}
              onOpenChange={(open) => (open ? setMode('delete') : closeDialog())}
            >
              <OGDialogTrigger asChild>
                <button
                  type="button"
                  className={iconButton}
                  aria-label={localize('com_agents_tabs_delete')}
                  data-testid="category-admin-delete"
                  onClick={() => setMode('delete')}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </OGDialogTrigger>
              <OGDialogTemplate
                title={localize('com_agents_tabs_delete')}
                showCloseButton={false}
                className="w-11/12 md:max-w-md"
                main={
                  <p className="text-sm text-text-secondary">
                    {localize('com_agents_tabs_delete_warning')}
                  </p>
                }
                buttons={
                  <div className="flex gap-2">
                    <Button type="button" variant="outline" onClick={closeDialog}>
                      {localize('com_ui_cancel')}
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      onClick={() => activeCategory && deleteMutation.mutate(activeCategory.value)}
                      disabled={busy}
                    >
                      {busy ? <Spinner /> : localize('com_ui_delete')}
                    </Button>
                  </div>
                }
              />
            </OGDialog>
          </TooltipAnchor>
        </>
      )}

      {/* Create / edit dialog body */}
      <OGDialog
        open={mode === 'create' || mode === 'edit'}
        onOpenChange={(open) => (!open ? closeDialog() : null)}
      >
        <OGDialogTemplate
          title={localize(mode === 'edit' ? 'com_agents_tabs_edit' : 'com_agents_tabs_new')}
          showCloseButton={false}
          className="w-11/12 md:max-w-md"
          main={
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="category-label" className="text-sm font-medium text-text-primary">
                  {localize('com_agents_tabs_name')}
                </Label>
                <Input
                  id="category-label"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  onBlur={() => setTouched(true)}
                  placeholder={localize('com_agents_tabs_name')}
                  className="w-full"
                  maxLength={60}
                  aria-invalid={touched && labelError != null}
                  aria-describedby="category-label-message"
                />
                <FieldMessage
                  id="category-label-message"
                  message={touched && labelError ? localize(labelError) : null}
                />
              </div>
              <div className="space-y-2">
                <Label
                  htmlFor="category-description"
                  className="text-sm font-medium text-text-primary"
                >
                  {localize('com_agents_tabs_description')}
                </Label>
                <Textarea
                  id="category-description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={localize('com_agents_tabs_description')}
                  className="min-h-[72px] w-full resize-none rounded-lg border border-border-light bg-transparent px-3 py-2 text-sm text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border-heavy"
                  rows={3}
                  maxLength={280}
                />
              </div>
            </div>
          }
          buttons={
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={closeDialog}>
                {localize('com_ui_cancel')}
              </Button>
              <Button type="button" variant="submit" onClick={handleSubmit} disabled={busy}>
                {busy ? <Spinner /> : localize(mode === 'edit' ? 'com_ui_save' : 'com_ui_create')}
              </Button>
            </div>
          }
        />
      </OGDialog>
    </div>
  );
};

export default CategoryAdminControls;
