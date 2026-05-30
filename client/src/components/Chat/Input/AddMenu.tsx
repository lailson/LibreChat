import React, { useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { Plus } from 'lucide-react';
import { FileUpload, TooltipAnchor, DropdownPopup } from '@librechat/client';
import type { TConversation } from 'librechat-data-provider';
import type { MenuItemProps } from '~/common';
import { SharePointPickerDialog } from '~/components/SharePoint';
import useFileAttachment from './Files/useFileAttachment';
import useToolsMenuItems from './useToolsMenuItems';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

interface AddMenuProps {
  conversation: TConversation | null;
  disableInputs: boolean;
  showTools: boolean;
}

/**
 * Single "+" entry point that merges file-upload options and tool toggles into
 * one menu, replacing the separate attach-file and tools trigger buttons. The
 * selected-tool pills continue to render alongside it from BadgeRow.
 */
function AddMenu({ conversation, disableInputs, showTools }: AddMenuProps) {
  const localize = useLocalize();
  const [isOpen, setIsOpen] = useState(false);

  const attach = useFileAttachment({ conversation, disableInputs });
  const toolItems = useToolsMenuItems({ enabled: showTools });

  const items: MenuItemProps[] = [];
  if (attach.items.length > 0) {
    items.push({ heading: localize('com_sidepanel_attach_files') }, ...attach.items);
  }
  if (toolItems.length > 0) {
    if (items.length > 0) {
      items.push({ separate: true });
    }
    items.push({ heading: localize('com_ui_tools') }, ...toolItems);
  }

  if (items.length === 0) {
    return null;
  }

  const trigger = (
    <TooltipAnchor
      render={
        <Ariakit.MenuButton
          id="add-menu-button"
          aria-label={localize('com_ui_add')}
          className={cn(
            'flex size-9 items-center justify-center rounded-full p-1 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-opacity-50',
            isOpen && 'bg-surface-hover',
          )}
        >
          <Plus className="size-5" aria-hidden="true" />
        </Ariakit.MenuButton>
      }
      id="add-menu-button"
      description={localize('com_ui_add')}
    />
  );

  const menu = (
    <DropdownPopup
      menuId="add-menu"
      className="overflow-visible"
      isOpen={isOpen}
      setIsOpen={setIsOpen}
      modal={true}
      unmountOnHide={true}
      trigger={trigger}
      items={items}
      iconClassName="mr-0"
    />
  );

  if (!attach.available) {
    return menu;
  }

  return (
    <>
      <FileUpload ref={attach.inputRef} handleFileChange={attach.handleFileChange}>
        {menu}
      </FileUpload>
      <SharePointPickerDialog
        isOpen={attach.isSharePointDialogOpen}
        onOpenChange={attach.setIsSharePointDialogOpen}
        onFilesSelected={attach.handleSharePointFilesSelected}
        isDownloading={attach.isSharePointProcessing}
        downloadProgress={attach.sharePointDownloadProgress}
        maxSelectionCount={attach.fileLimit}
      />
    </>
  );
}

export default React.memo(AddMenu);
