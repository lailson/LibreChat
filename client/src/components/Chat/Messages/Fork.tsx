import { Split } from 'lucide-react';
import { useRecoilValue } from 'recoil';
import { useToastContext } from '@librechat/client';
import { ForkOptions } from 'librechat-data-provider';
import { useLocalize, useNavigateToConvo } from '~/hooks';
import { useForkConvoMutation } from '~/data-provider';
import { cn } from '~/utils';
import store from '~/store';

/**
 * Single-action fork button: duplicates the conversation up to this message,
 * including only the visible (direct-path) messages. The fork mode and the
 * "start fork here" toggle are configured in Settings → Chat (ForkSettings);
 * this button just applies the saved default (visible-only out of the box).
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
  const { showToast } = useToastContext();
  const { navigateToConvo } = useNavigateToConvo();
  const forkSetting = useRecoilValue(store.forkSetting);
  const splitAtTarget = useRecoilValue(store.splitAtTarget);

  const buttonStyle = cn(
    'hover-button rounded-lg p-1.5 text-text-secondary-alt',
    'hover:text-text-primary hover:bg-surface-hover',
    'md:group-hover:visible md:group-focus-within:visible md:group-[.final-completion]:visible',
    !isLast && 'md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100',
    'focus-visible:ring-2 focus-visible:ring-black dark:focus-visible:ring-white focus-visible:outline-none',
  );

  const forkConvo = useForkConvoMutation({
    onSuccess: (data) => {
      navigateToConvo(data.conversation);
      showToast({
        message: localize('com_ui_fork_success'),
        status: 'success',
      });
    },
    onMutate: () => {
      showToast({
        message: localize('com_ui_fork_processing'),
        status: 'info',
      });
    },
    onError: (error) => {
      /** Rate limit error (429 status code) */
      const isRateLimitError =
        (error as any)?.response?.status === 429 ||
        (error as any)?.status === 429 ||
        (error as any)?.statusCode === 429;

      showToast({
        message: isRateLimitError
          ? localize('com_ui_fork_error_rate_limit')
          : localize('com_ui_fork_error'),
        status: 'error',
      });
    },
  });

  const conversationId = _convoId ?? '';
  if (!forkingSupported || !conversationId || !messageId) {
    return null;
  }

  const handleFork = () => {
    forkConvo.mutate({
      messageId,
      conversationId,
      option: forkSetting || ForkOptions.DIRECT_PATH,
      splitAtTarget,
      latestMessageId,
      ...(title ? { newTitle: localize('com_ui_fork_copy_title', { 0: title }) } : {}),
    });
  };

  return (
    <button
      className={buttonStyle}
      onClick={handleFork}
      type="button"
      title={localize('com_ui_fork_duplicate_visible')}
      aria-label={localize('com_ui_fork_duplicate_visible')}
    >
      <Split size="19" aria-hidden="true" />
    </button>
  );
}
