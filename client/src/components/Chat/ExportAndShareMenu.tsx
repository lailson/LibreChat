import { useState, useId, useRef } from 'react';
import { useRecoilValue } from 'recoil';
import * as Ariakit from '@ariakit/react';
import { Upload, Share2 } from 'lucide-react';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import { DropdownPopup, TooltipAnchor, useMediaQuery } from '@librechat/client';
import type * as t from '~/common';
import ExportModal from '~/components/Nav/ExportConversation/ExportModal';
import { ShareButton } from '~/components/Conversations/ConvoOptions';
import { useHasAccess, useLocalize } from '~/hooks';
import store from '~/store';

export default function ExportAndShareMenu({
  isSharedButtonEnabled,
}: {
  isSharedButtonEnabled: boolean;
}) {
  const localize = useLocalize();
  const [showExports, setShowExports] = useState(false);
  const [isPopoverActive, setIsPopoverActive] = useState(false);
  const [showShareDialog, setShowShareDialog] = useState(false);

  const menuId = useId();
  const shareButtonRef = useRef<HTMLButtonElement>(null);
  const exportButtonRef = useRef<HTMLButtonElement>(null);
  const canCreateSharedLinks = useHasAccess({
    permissionType: PermissionTypes.SHARED_LINKS,
    permission: Permissions.CREATE,
  });
  const isSmallScreen = useMediaQuery('(max-width: 768px)');
  const conversation = useRecoilValue(store.conversationByIndex(0));

  const exportable =
    conversation &&
    conversation.conversationId != null &&
    conversation.conversationId !== 'new' &&
    conversation.conversationId !== 'search';

  if (exportable === false) {
    return null;
  }

  const shareHandler = () => {
    setShowShareDialog(true);
  };

  const exportHandler = () => {
    setShowExports(true);
  };

  const dropdownItems: t.MenuItemProps[] = [
    {
      label: localize('com_ui_share'),
      onClick: shareHandler,
      icon: <Share2 className="icon-md mr-2 text-text-secondary" />,
      show: isSharedButtonEnabled && canCreateSharedLinks,
      /** NOTE: THE FOLLOWING PROPS ARE REQUIRED FOR MENU ITEMS THAT OPEN DIALOGS */
      hideOnClick: false,
      ref: shareButtonRef,
      render: (props) => <button {...props} data-testid="share-conversation-menu-item" />,
    },
    {
      label: localize('com_endpoint_export'),
      onClick: exportHandler,
      icon: <Upload className="icon-md mr-2 text-text-secondary" />,
      /** NOTE: THE FOLLOWING PROPS ARE REQUIRED FOR MENU ITEMS THAT OPEN DIALOGS */
      hideOnClick: false,
      ref: exportButtonRef,
      render: (props) => <button {...props} />,
    },
  ];

  const iconButtonClassName =
    'inline-flex size-10 flex-shrink-0 items-center justify-center rounded-md border-0 bg-surface-tertiary text-text-primary transition-all ease-in-out hover:bg-surface-active disabled:pointer-events-none disabled:opacity-50';

  return (
    <>
      {isSmallScreen ? (
        <DropdownPopup
          portal={true}
          menuId={menuId}
          focusLoop={true}
          unmountOnHide={true}
          isOpen={isPopoverActive}
          setIsOpen={setIsPopoverActive}
          trigger={
            <TooltipAnchor
              description={localize('com_endpoint_export_share')}
              render={
                <Ariakit.MenuButton
                  id="export-menu-button"
                  aria-label={localize('com_ui_export_options')}
                  className={`${iconButtonClassName} radix-state-open:bg-surface-active`}
                >
                  <Share2
                    className="icon-lg text-text-primary"
                    aria-hidden="true"
                    focusable="false"
                  />
                </Ariakit.MenuButton>
              }
            />
          }
          items={dropdownItems}
          className=""
        />
      ) : (
        <>
          {isSharedButtonEnabled && (
            <TooltipAnchor
              description={localize('com_ui_share')}
              render={
                <button
                  ref={shareButtonRef}
                  id="share-menu-button"
                  aria-label={localize('com_ui_share')}
                  onClick={shareHandler}
                  className={iconButtonClassName}
                >
                  <Share2
                    className="icon-lg text-text-primary"
                    aria-hidden="true"
                    focusable="false"
                  />
                </button>
              }
            />
          )}
          <TooltipAnchor
            description={localize('com_endpoint_export')}
            render={
              <button
                ref={exportButtonRef}
                id="export-menu-button"
                aria-label={localize('com_endpoint_export')}
                onClick={exportHandler}
                className={iconButtonClassName}
              >
                <Upload
                  className="icon-lg text-text-primary"
                  aria-hidden="true"
                  focusable="false"
                />
              </button>
            }
          />
        </>
      )}
      <ExportModal
        open={showExports}
        onOpenChange={setShowExports}
        conversation={conversation}
        triggerRef={exportButtonRef}
        aria-label={localize('com_ui_export_convo_modal')}
      />
      <ShareButton
        triggerRef={shareButtonRef}
        conversationId={conversation.conversationId ?? ''}
        open={showShareDialog}
        onOpenChange={setShowShareDialog}
      />
    </>
  );
}
