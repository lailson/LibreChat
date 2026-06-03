import { memo } from 'react';
import * as Ariakit from '@ariakit/react';
import { Ellipsis } from 'lucide-react';
import { EditIcon } from '@librechat/client';
import type { TFeedback } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import Feedback from './Feedback';
import MessageForkMenu from './MessageForkMenu';
import { cn } from '~/utils';

type MessageActionsMenuProps = {
  messageId: string;
  isLast: boolean;
  isEditing: boolean;
  canEdit: boolean;
  onEdit: () => void;
  feedback?: TFeedback;
  handleFeedback?: ({ feedback }: { feedback: TFeedback | undefined }) => void;
  conversationId?: string | null;
  forkingSupported?: boolean;
  latestMessageId?: string;
  title?: string | null;
};

const triggerClasses = (isOpen: boolean, isLast: boolean) =>
  cn(
    'hover-button rounded-lg p-1.5 text-text-secondary-alt',
    'hover:text-text-primary hover:bg-surface-hover',
    'md:group-hover:visible md:group-focus-within:visible md:group-[.final-completion]:visible',
    !isLast && 'md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100',
    'focus-visible:ring-2 focus-visible:ring-black dark:focus-visible:ring-white focus-visible:outline-none',
    isOpen && 'active text-text-primary bg-surface-hover opacity-100',
  );

/**
 * Overflow menu for messages: houses the edit action, the thumbs up/down feedback
 * (assistant only, with their nested reason-tag popovers), and the Fork submenu (the
 * three fork target modes). Keeping these sub-popovers open requires not closing this
 * menu when interaction moves into them — hence the `hideOnInteractOutside` guard below.
 */
function MessageActionsMenu({
  messageId,
  isLast,
  isEditing,
  canEdit,
  onEdit,
  feedback,
  handleFeedback,
  conversationId,
  forkingSupported,
  latestMessageId,
  title,
}: MessageActionsMenuProps) {
  const localize = useLocalize();
  const menu = Ariakit.usePopoverStore({ placement: 'bottom-end' });
  const isOpen = Ariakit.useStoreState(menu, (state) => state.open);

  const hasFeedback = handleFeedback != null;
  const showFork = !!(forkingSupported && conversationId && messageId);
  if (!canEdit && !hasFeedback && !showFork) {
    return null;
  }

  const handleEdit = () => {
    menu.hide();
    onEdit();
  };

  return (
    <>
      <Ariakit.PopoverAnchor
        store={menu}
        render={
          <button
            id={`message-actions-${messageId}`}
            className={triggerClasses(isOpen, isLast)}
            onClick={() => menu.toggle()}
            type="button"
            title={localize('com_ui_more_options')}
            aria-label={localize('com_ui_more_options')}
            aria-haspopup="menu"
            aria-expanded={isOpen}
          >
            <Ellipsis size={19} aria-hidden="true" />
          </button>
        }
      />
      <Ariakit.Popover
        store={menu}
        gutter={8}
        portal
        unmountOnHide
        hideOnInteractOutside={(event: Event) =>
          !(event.target as HTMLElement | null)?.closest?.(
            '[data-feedback-popover],[data-submenu-popover],[role="dialog"]',
          )
        }
        className="popover-animate flex w-max min-w-[12rem] flex-col gap-0.5 overflow-hidden rounded-2xl border border-border-medium bg-surface-secondary p-1.5 shadow-lg"
      >
        {canEdit && (
          <button
            className="flex w-full items-center gap-3 whitespace-nowrap rounded-xl p-2 text-text-secondary transition-colors duration-200 hover:bg-surface-hover hover:text-text-primary"
            onClick={handleEdit}
            type="button"
            aria-pressed={isEditing}
          >
            <EditIcon size="19" aria-hidden="true" />
            <span>{localize('com_ui_edit')}</span>
          </button>
        )}
        {hasFeedback && (
          <Feedback inMenu handleFeedback={handleFeedback} feedback={feedback} isLast={isLast} />
        )}
        {showFork && (
          <MessageForkMenu
            messageId={messageId}
            conversationId={conversationId ?? ''}
            latestMessageId={latestMessageId}
            title={title}
          />
        )}
      </Ariakit.Popover>
    </>
  );
}

export default memo(MessageActionsMenu);
