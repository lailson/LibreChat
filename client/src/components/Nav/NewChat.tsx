import React, { useCallback } from 'react';
import { Link } from 'react-router-dom';
import { QueryKeys } from 'librechat-data-provider';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronFirst } from 'lucide-react';
import { TooltipAnchor, NewChatIcon, MobileSidebar, Button } from '@librechat/client';
import { CLOSE_SIDEBAR_ID, OPEN_SIDEBAR_ID } from '~/components/Chat/Menus/OpenSidebar';
import { useGetStartupConfig } from '~/data-provider';
import { useLocalize, useNewConvo } from '~/hooks';
import { clearMessagesCache, cn } from '~/utils';
import { FAVICON_96 } from '~/utils/logoPath';
import store from '~/store';

export default function NewChat({
  index = 0,
  toggleNav,
  subHeaders,
  isSmallScreen,
}: {
  index?: number;
  toggleNav: () => void;
  isSmallScreen?: boolean;
  subHeaders?: React.ReactNode;
}) {
  const queryClient = useQueryClient();
  /** Note: this component needs an explicit index passed if using more than one */
  const { newConversation: newConvo } = useNewConvo(index);
  const localize = useLocalize();
  const { data: startupConfig } = useGetStartupConfig();
  const { conversation } = store.useCreateConversationAtom(index);

  const appTitle = startupConfig?.appTitle ?? 'LabsChat.Ai';

  const handleToggleNav = useCallback(() => {
    toggleNav();
    // Delay focus until after the sidebar animation completes (200ms)
    setTimeout(() => {
      document.getElementById(OPEN_SIDEBAR_ID)?.focus();
    }, 250);
  }, [toggleNav]);

  const clickHandler: React.MouseEventHandler<HTMLAnchorElement> = useCallback(
    (e) => {
      // Let browser handle modified/non-left clicks (new tab, context menu, etc.)
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }

      e.preventDefault();
      clearMessagesCache(queryClient, conversation?.conversationId);
      queryClient.invalidateQueries([QueryKeys.messages]);
      newConvo();
      if (isSmallScreen) {
        toggleNav();
      }
    },
    [queryClient, conversation, newConvo, toggleNav, isSmallScreen],
  );

  return (
    <>
      <div className="flex items-start justify-between gap-2 px-0.5 py-[2px] md:py-2">
        <Link
          to="/c/new"
          state={{ focusChat: true }}
          onClick={clickHandler}
          data-testid="nav-brand-link"
          aria-label={appTitle}
          className="flex min-w-0 items-end gap-2 pl-1"
        >
          <span className="flex size-10 shrink-0 items-center justify-center">
            <img
              src={FAVICON_96}
              alt=""
              aria-hidden="true"
              className="size-8 rounded-md object-cover"
            />
          </span>
          <span className="mb-1 break-words font-sans text-lg font-semibold leading-tight tracking-tight text-text-primary">
            {appTitle}
          </span>
        </Link>
        <TooltipAnchor
          description={localize('com_nav_close_sidebar')}
          render={
            <Button
              id={CLOSE_SIDEBAR_ID}
              size="icon"
              variant="outline"
              data-testid="close-sidebar-button"
              aria-label={localize('com_nav_close_sidebar')}
              aria-expanded={true}
              className="shrink-0 rounded-full border-none bg-surface-tertiary duration-0 hover:bg-surface-active focus-visible:ring-inset focus-visible:ring-black focus-visible:ring-offset-0 dark:focus-visible:ring-white md:rounded-md"
              onClick={handleToggleNav}
            >
              <ChevronFirst aria-hidden="true" className="max-md:hidden" />
              <MobileSidebar
                aria-hidden="true"
                className="icon-lg m-1 inline-flex items-center justify-center md:hidden"
              />
            </Button>
          }
        />
      </div>
      <Link
        to="/c/new"
        state={{ focusChat: true }}
        onClick={clickHandler}
        data-testid="nav-new-chat-button"
        aria-label={localize('com_ui_new_chat')}
        className={cn(
          'mb-2 flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-opacity duration-150',
          'bg-text-primary text-surface-primary hover:opacity-90',
        )}
      >
        <NewChatIcon className="icon-md shrink-0 text-surface-primary" />
        {localize('com_ui_new_chat')}
      </Link>
      {subHeaders != null ? subHeaders : null}
    </>
  );
}
