import { useCallback } from 'react';
import { useToastContext } from '@librechat/client';
import { useLocalize, useNavigateToConvo } from '~/hooks';
import { useForkConvoMutation } from '~/data-provider';

type ForkErrorShape = {
  response?: { status?: number };
  status?: number;
  statusCode?: number;
};

function isRateLimitError(error: unknown): boolean {
  if (error == null || typeof error !== 'object') {
    return false;
  }
  const err = error as ForkErrorShape;
  return err.response?.status === 429 || err.status === 429 || err.statusCode === 429;
}

/**
 * Shared fork code path for both the inline fork button and the ⋯ → Fork submenu:
 * one mutation (processing → navigate + success / rate-limit-aware error toasts) and a
 * `fork(option, splitAtTarget)` dispatcher that preserves the omit-newTitle-when-empty
 * behavior the Fork spec asserts.
 */
export default function useForkConversation({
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
  const { showToast } = useToastContext();
  const { navigateToConvo } = useNavigateToConvo();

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
      showToast({
        message: isRateLimitError(error)
          ? localize('com_ui_fork_error_rate_limit')
          : localize('com_ui_fork_error'),
        status: 'error',
      });
    },
  });

  const fork = useCallback(
    (option: string, splitAtTarget: boolean) => {
      forkConvo.mutate({
        messageId,
        conversationId,
        option,
        splitAtTarget,
        latestMessageId,
        ...(title ? { newTitle: localize('com_ui_fork_copy_title', { 0: title }) } : {}),
      });
    },
    [forkConvo, messageId, conversationId, latestMessageId, title, localize],
  );

  return { forkConvo, fork };
}
