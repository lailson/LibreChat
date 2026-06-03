import React from 'react';
import * as Ariakit from '@ariakit/react';
import { GitCommit, GitBranchPlus, ListTree } from 'lucide-react';
import { ForkOptions } from 'librechat-data-provider';
import { useRecoilValue } from 'recoil';
import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';
import useForkConversation from './useForkConversation';
import { menuRowClasses } from './messageMenu';
import store from '~/store';

type ForkModeRow = {
  option: ForkOptions;
  label: TranslationKeys;
  icon: React.ReactNode;
};

const FORK_MODES: ForkModeRow[] = [
  {
    option: ForkOptions.DIRECT_PATH,
    label: 'com_ui_fork_visible',
    icon: <GitCommit size="19" className="rotate-90" aria-hidden="true" />,
  },
  {
    option: ForkOptions.INCLUDE_BRANCHES,
    label: 'com_ui_fork_branches',
    icon: <GitBranchPlus size="19" className="rotate-180" aria-hidden="true" />,
  },
  {
    option: ForkOptions.TARGET_LEVEL,
    label: 'com_ui_fork_all_target',
    icon: <ListTree size="19" aria-hidden="true" />,
  },
];

/**
 * "Fork" row inside the ⋯ actions menu that opens a nested submenu of the three fork
 * target modes (a one-off per-fork override of the Settings → Chat default). The submenu
 * popover is tagged `data-submenu-popover` so the parent menu's keep-open guard doesn't
 * close it mid-interaction. Forks honor the configured `splitAtTarget`.
 */
export default function MessageForkMenu({
  messageId,
  conversationId,
  latestMessageId,
  title,
}: {
  messageId: string;
  conversationId: string;
  latestMessageId?: string;
  title?: string | null;
}) {
  const localize = useLocalize();
  const splitAtTarget = useRecoilValue(store.splitAtTarget);
  const submenu = Ariakit.usePopoverStore({ placement: 'bottom-end' });
  const isOpen = Ariakit.useStoreState(submenu, (state) => state.open);
  const { fork } = useForkConversation({ messageId, conversationId, latestMessageId, title });

  const handleFork = (option: ForkOptions) => (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    submenu.hide();
    fork(option, splitAtTarget);
  };

  return (
    <>
      <Ariakit.PopoverAnchor
        store={submenu}
        render={
          <button
            className={menuRowClasses(isOpen)}
            onClick={() => submenu.toggle()}
            type="button"
            aria-haspopup="menu"
            aria-expanded={isOpen}
          >
            <GitBranchPlus size="19" aria-hidden="true" />
            <span>{localize('com_ui_fork')}</span>
          </button>
        }
      />
      <Ariakit.Popover
        store={submenu}
        gutter={8}
        portal
        unmountOnHide
        data-submenu-popover
        className="popover-animate flex w-max min-w-[12rem] flex-col gap-0.5 overflow-hidden rounded-2xl border border-border-medium bg-surface-secondary p-1.5 shadow-lg"
      >
        {FORK_MODES.map(({ option, label, icon }) => (
          <button
            key={option}
            className={menuRowClasses(false)}
            onClick={handleFork(option)}
            type="button"
          >
            {icon}
            <span>{localize(label)}</span>
          </button>
        ))}
      </Ariakit.Popover>
    </>
  );
}
