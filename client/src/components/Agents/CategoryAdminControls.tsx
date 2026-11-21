import React, { useRef, useState } from 'react';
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
import type { TranslationKeys } from '~/hooks';
import {
  useCreateAgentCategoryMutation,
  useDeleteAgentCategoryMutation,
  useUpdateAgentCategoryMutation,
} from '~/data-provider';
import { useAuthContext, useLocalize } from '~/hooks';
import { cn } from '~/utils';

type DialogMode = 'create' | 'edit' | 'delete';

/** The server's stable error codes (packages/api marketplaceCategories) the
 * client localizes; anything else falls back to the generic message. */
const TAB_ERROR_KEYS = new Set<TranslationKeys>([
  'com_agents_tabs_err_tab_builtin',
  'com_agents_tabs_err_tab_exists',
  'com_agents_tabs_err_tab_has_agents',
  'com_agents_tabs_err_tab_name_required',
  'com_agents_tabs_err_tab_not_found',
  'com_agents_tabs_err_tab_reserved',
  'com_agents_tabs_err_tab_value_invalid',
]);

function tabErrorKey(error: unknown): TranslationKeys {
  const code = (error as { response?: { data?: { code?: string } } })?.response?.data?.code;
  const key = `com_agents_tabs_err_${String(code ?? '').toLowerCase()}` as TranslationKeys;
  return TAB_ERROR_KEYS.has(key) ? key : 'com_agents_tabs_save_failed';
}

/**
 * CategoryAdminControls — admin management of the Loja's tabs (TASK-346).
 *
 * Renders only for ADMINs; the routes double-check the capability
 * server-side. One dialog per action, trigger and content together (focus
 * returns to the trigger on close). The server answers refusals with a
 * stable code the toast localizes. `onDeleted` lets the Loja move off a tab
 * that just ceased to exist.
 */
const CategoryAdminControls = ({
  activeCategory,
  onDeleted,
  className,
}: {
  activeCategory?: t.TMarketplaceCategory;
  onDeleted?: (value: string) => void;
  className?: string;
}) => {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const { showToast } = useToastContext();
  const [mode, setMode] = useState<DialogMode | null>(null);
  const [label, setLabel] = useState('');
  const [description, setDescription] = useState('');
  const [touched, setTouched] = useState(false);
  /** Bumped on every dialog open/close: a mutation's success only closes
   * the dialog of the opening that submitted it — cancel edit A, open edit
   * B, and A's late success must not close B nor wipe its form. */
  const dialogSession = useRef(0);
  const mutateSession = useRef(0);

  const closeDialog = () => {
    dialogSession.current += 1;
    setMode(null);
    setLabel('');
    setDescription('');
    setTouched(false);
  };

  const openCreate = () => {
    dialogSession.current += 1;
    setLabel('');
    setDescription('');
    setTouched(false);
    setMode('create');
  };

  const openEdit = () => {
    if (!activeCategory) {
      return;
    }
    dialogSession.current += 1;
    setLabel(activeCategory.label ?? '');
    setDescription(activeCategory.description ?? '');
    setTouched(false);
    setMode('edit');
  };

  const onToastError = (error: unknown) =>
    showToast({ status: 'error', message: localize(tabErrorKey(error)) });

  /** Success only closes the dialog of the opening that submitted: same
   * mode re-opened meanwhile is a NEW session and stays open. */
  const closeIfSubmittedSession = () => {
    if (mutateSession.current === dialogSession.current) {
      closeDialog();
    }
  };
  const createMutation = useCreateAgentCategoryMutation({
    onSuccess: () => {
      closeIfSubmittedSession();
      showToast({ status: 'success', message: localize('com_agents_tabs_created') });
    },
    onError: onToastError,
  });
  const updateMutation = useUpdateAgentCategoryMutation({
    onSuccess: () => {
      closeIfSubmittedSession();
      showToast({ status: 'success', message: localize('com_agents_tabs_updated') });
    },
    onError: onToastError,
  });
  const deleteMutation = useDeleteAgentCategoryMutation({
    onSuccess: (_result, value) => {
      closeIfSubmittedSession();
      showToast({ status: 'success', message: localize('com_agents_tabs_deleted') });
      onDeleted?.(value);
    },
    onError: onToastError,
  });

  if (user?.role !== SystemRoles.ADMIN) {
    return null;
  }

  const busy = createMutation.isLoading || updateMutation.isLoading || deleteMutation.isLoading;
  const isCustom = activeCategory?.custom === true;
  const labelError = label.trim() ? null : 'com_agents_tabs_name_required';

  const handleSubmit = () => {
    setTouched(true);
    if (labelError) {
      return;
    }
    mutateSession.current = dialogSession.current;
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

  const formMain = (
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
        <Label htmlFor="category-description" className="text-sm font-medium text-text-primary">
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
  );

  const formButtons = (
    <div className="flex gap-2">
      <Button type="button" variant="outline" onClick={closeDialog}>
        {localize('com_ui_cancel')}
      </Button>
      <Button type="button" variant="submit" onClick={handleSubmit} disabled={busy}>
        {busy && <Spinner />}
        {localize(mode === 'edit' ? 'com_ui_save' : 'com_ui_create')}
      </Button>
    </div>
  );

  return (
    <div className={cn('flex items-center justify-center gap-1.5 pb-3', className)}>
      <OGDialog
        open={mode === 'create'}
        onOpenChange={(open) => (open ? openCreate() : closeDialog())}
      >
        <TooltipAnchor description={localize('com_agents_tabs_new')}>
          <OGDialogTrigger asChild>
            <button
              type="button"
              className={iconButton}
              aria-label={localize('com_agents_tabs_new')}
              data-testid="category-admin-new"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
            </button>
          </OGDialogTrigger>
        </TooltipAnchor>
        <OGDialogTemplate
          title={localize('com_agents_tabs_new')}
          showCloseButton={false}
          className="w-11/12 md:max-w-md"
          main={formMain}
          buttons={formButtons}
        />
      </OGDialog>

      {isCustom && (
        <>
          <OGDialog
            open={mode === 'edit'}
            onOpenChange={(open) => (open ? openEdit() : closeDialog())}
          >
            <TooltipAnchor description={localize('com_agents_tabs_edit')}>
              <OGDialogTrigger asChild>
                <button
                  type="button"
                  className={iconButton}
                  aria-label={localize('com_agents_tabs_edit')}
                  data-testid="category-admin-edit"
                >
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                </button>
              </OGDialogTrigger>
            </TooltipAnchor>
            <OGDialogTemplate
              title={localize('com_agents_tabs_edit')}
              showCloseButton={false}
              className="w-11/12 md:max-w-md"
              main={formMain}
              buttons={formButtons}
            />
          </OGDialog>

          <OGDialog
            open={mode === 'delete'}
            onOpenChange={(open) => (open ? setMode('delete') : closeDialog())}
          >
            <TooltipAnchor description={localize('com_agents_tabs_delete')}>
              <OGDialogTrigger asChild>
                <button
                  type="button"
                  className={iconButton}
                  aria-label={localize('com_agents_tabs_delete')}
                  data-testid="category-admin-delete"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </OGDialogTrigger>
            </TooltipAnchor>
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
                    onClick={() => {
                      if (!activeCategory) {
                        return;
                      }
                      mutateSession.current = dialogSession.current;
                      deleteMutation.mutate(activeCategory.value);
                    }}
                    disabled={busy}
                  >
                    {busy && <Spinner />}
                    {localize('com_ui_delete')}
                  </Button>
                </div>
              }
            />
          </OGDialog>
        </>
      )}
    </div>
  );
};

export default CategoryAdminControls;
