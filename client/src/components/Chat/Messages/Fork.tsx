import { Split } from 'lucide-react';
import { useRecoilValue } from 'recoil';
import { ForkOptions } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import useForkConversation from './useForkConversation';
import { cn } from '~/utils';
import store from '~/store';

/**
 * Single-action button that copies the conversation up to this message into a new chat,
 * using the copy scope + "copy from here" toggle configured in Settings → Chat
 * (ForkSettings), defaulting to this-conversation-only (`DIRECT_PATH`) out of the box.
 * The ⋯ → "Copy to new chat" submenu offers a one-off per-copy scope override; both share
 * `useForkConversation`. The tooltip stays scope-neutral so it's honest for every mode.
 */
export default function Fork({
  messageId,
  conversationId: _convoId,
  forkingSupported = false,
  latestMessageId,
  isLast = false,
  title,
}: {
  messageId: string;
  conversationId: string | null;
  forkingSupported?: boolean;
  latestMessageId?: string;
  isLast?: boolean;
  title?: string | null;
}) {
  const localize = useLocalize();
  const forkSetting = useRecoilValue(store.forkSetting);
  const splitAtTarget = useRecoilValue(store.splitAtTarget);

  const conversationId = _convoId ?? '';
  const { fork } = useForkConversation({
    messageId,
    conversationId,
    latestMessageId,
    title,
  });

  const buttonStyle = cn(
    'hover-button rounded-lg p-1.5 text-text-secondary-alt',
    'hover:text-text-primary hover:bg-surface-hover',
    'group-hover:visible group-focus-within:visible group-[.final-completion]:visible',
    !isLast &&
      'group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:hover)]:opacity-0',
    'focus-visible:ring-2 focus-visible:ring-black dark:focus-visible:ring-white focus-visible:outline-none',
  );

  if (!forkingSupported || !conversationId || !messageId) {
    return null;
  }

  const activeOption = forkSetting || ForkOptions.DIRECT_PATH;
  const label = localize('com_ui_fork_duplicate_visible');

  const handleFork = () => fork(activeOption, splitAtTarget);

  return (
    <button
      className={buttonStyle}
      onClick={handleFork}
      type="button"
      title={label}
      aria-label={label}
    >
      <Split size="19" aria-hidden="true" />
    </button>
  );
}
