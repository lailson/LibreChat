import React, { useState, useMemo, useCallback, memo } from 'react';
import { useAtomValue } from 'jotai';
import { useRecoilState } from 'recoil';
import { EditIcon, Clipboard, CheckMark, ContinueIcon, RegenerateIcon } from '@librechat/client';
import { findMessageById, isUserInitiatedCompaction } from 'librechat-data-provider';
import type { TConversation, TMessage, TFeedback } from 'librechat-data-provider';
import { useMessagesIsSubmitting, useOptionalMessagesOperations } from '~/Providers';
import { useGenerationsByLatest, useLocalize } from '~/hooks';
import { hasEditablePart } from './Content/editableParts';
import { revealedQueuedTurnFamily } from '~/store/steer';
import { Fork } from '~/components/Conversations';
import MessageAudio from './MessageAudio';
import MessageActionsMenu from './MessageActionsMenu';
import { cn } from '~/utils';
import store from '~/store';

type THoverButtons = {
  isEditing: boolean;
  enterEdit: (cancel?: boolean) => void;
  copyToClipboard: (setIsCopied: React.Dispatch<React.SetStateAction<boolean>>) => void;
  conversation: TConversation | null;
  message: TMessage;
  regenerate: () => void;
  handleContinue: (e: React.MouseEvent<HTMLButtonElement>) => void;
  /** The tail as of the row's last render, which the row re-renders on whenever
   *  this message enters or leaves it; compared against, never sent anywhere. */
  latestMessageId?: string;
  /** The tail at call time, for actions that send it (forking at a split target). */
  getLatestMessageId?: () => string | undefined;
  /** Upstream v0.8.8: the spec/render path passes it; ours derives copy support internally. */
  getCanCopy?: () => boolean;
  /** Casa: prop direta (specs/call sites do fork); upstream usa o hook abaixo. */
  isSubmitting?: boolean;
  isLast: boolean;
  index: number;
  handleFeedback?: ({ feedback }: { feedback: TFeedback | undefined }) => void;
};

type HoverButtonProps = {
  id?: string;
  onClick: (e?: React.MouseEvent<HTMLButtonElement>) => void;
  title: string;
  icon: React.ReactNode;
  isActive?: boolean;
  isVisible?: boolean;
  isDisabled?: boolean;
  isLast?: boolean;
  className?: string;
  buttonStyle?: string;
  dataTestId?: string;
};

const extractMessageContent = (message: TMessage): string => {
  if (typeof message.content === 'string') {
    return message.content;
  }

  if (Array.isArray(message.content)) {
    return message.content
      .map((part) => {
        if (part == null) {
          return '';
        }
        if (typeof part === 'string') {
          return part;
        }
        if ('text' in part) {
          return part.text || '';
        }
        return '';
      })
      .join('');
  }

  return message.text || '';
};

const HoverButton = memo(
  ({
    id,
    onClick,
    title,
    icon,
    isActive = false,
    isVisible = true,
    isDisabled = false,
    isLast = false,
    className = '',
    dataTestId,
  }: HoverButtonProps) => {
    const buttonStyle = cn(
      'hover-button rounded-lg p-1.5 text-text-secondary-alt',
      'hover:text-text-primary hover:bg-surface-hover',
      'group-hover:visible group-focus-within:visible group-[.final-completion]:visible',
      !isLast &&
        'group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:hover)]:opacity-0',
      !isVisible && 'opacity-0',
      'focus-visible:ring-2 focus-visible:ring-black dark:focus-visible:ring-white focus-visible:outline-none',
      isActive && isVisible && 'active text-text-primary bg-surface-hover',
      className,
    );

    return (
      <button
        id={id}
        data-testid={dataTestId}
        className={buttonStyle}
        onClick={onClick}
        type="button"
        title={title}
        disabled={isDisabled}
      >
        {icon}
      </button>
    );
  },
);

HoverButton.displayName = 'HoverButton';

const HoverButtons = ({
  index,
  isEditing,
  enterEdit,
  copyToClipboard,
  conversation,
  message,
  regenerate,
  handleContinue,
  latestMessageId,
  getLatestMessageId: _getLatestMessageId,
  isSubmitting: isSubmittingProp,
  isLast,
  handleFeedback,
}: THoverButtons) => {
  const localize = useLocalize();
  /** Subscribed here rather than passed down: a send toggles the rerun controls on
   *  every row, and only this toolbar has to re-render for it. */
  const hookSubmitting = useMessagesIsSubmitting();
  const isSubmitting = isSubmittingProp ?? hookSubmitting;
  const [isCopied, setIsCopied] = useState(false);
  const [TextToSpeech] = useRecoilState<boolean>(store.textToSpeech);
  const { getMessages } = useOptionalMessagesOperations();
  const pendingReveal = useAtomValue(revealedQueuedTurnFamily(conversation?.conversationId ?? ''));

  const endpoint = useMemo(() => {
    if (!conversation) {
      return '';
    }
    return conversation.endpointType ?? conversation.endpoint;
  }, [conversation]);

  /** Which turn a rerun would replay, resolved for a model turn only. The lookup
   *  goes through the messages array's memoized id index, so a conversation is
   *  indexed once for all its rows rather than scanned once per row, and the memo
   *  is keyed on the parent id: `getMessages` is a cache read, not a subscription,
   *  and a parent's authorship never changes. Outside the messages view (a search
   *  row) the thread is unavailable and the answer stays unknown; with the thread
   *  in hand a parent that does not resolve is absent — an imported reply the
   *  lineage left at the root — and there is no turn to replay, which `regenerate`
   *  can only log about once the button is pressed. */
  const parentIsUserMessage = useMemo(() => {
    if (message.isCreatedByUser === true) {
      return undefined;
    }
    const messages = getMessages();
    if (messages == null) {
      return undefined;
    }
    return findMessageById(messages, message.parentMessageId)?.isCreatedByUser === true;
  }, [getMessages, message.isCreatedByUser, message.parentMessageId]);

  /** Resolved only if the row has nothing to replay, because the artifact check
   *  inside parses markdown. */
  const getHasEditablePart = useCallback(() => hasEditablePart(message), [message]);

  /** A pending queued follow-up is a generation about to start: no rerun or
   *  continuation may race it, exactly as while a run is submitting. */
  const generationCapabilities = useGenerationsByLatest({
    isEditing,
    isSubmitting: isSubmitting || pendingReveal != null,
    error: message.error,
    endpoint: endpoint ?? '',
    messageId: message.messageId,
    searchResult: message.searchResult,
    finish_reason: message.finish_reason,
    isCreatedByUser: message.isCreatedByUser,
    getHasEditablePart,
    parentIsUserMessage,
    isUserInitiatedCompaction: isUserInitiatedCompaction(message),
    latestMessageId: latestMessageId,
  });

  const {
    hideEditButton,
    regenerateEnabled,
    continueSupported,
    forkingSupported,
    isEditableEndpoint,
  } = generationCapabilities;

  if (!conversation) {
    return null;
  }

  const { isCreatedByUser, error } = message;

  if (error === true) {
    return (
      <div className="visible flex justify-center self-end lg:justify-start">
        {regenerateEnabled && (
          <HoverButton
            onClick={regenerate}
            title={localize('com_ui_regenerate')}
            icon={<RegenerateIcon size="19" />}
            isLast={isLast}
            dataTestId={isLast ? 'regenerate-generation-button' : undefined}
          />
        )}
      </div>
    );
  }

  const onEdit = () => {
    if (isEditing) {
      return enterEdit(true);
    }
    enterEdit();
  };

  const handleCopy = () => copyToClipboard(setIsCopied);

  return (
    <div className="group visible flex justify-center gap-0.5 self-end focus-within:outline-none lg:justify-start">
      {/* Text to Speech */}
      {TextToSpeech && (
        <MessageAudio
          index={index}
          isLast={isLast}
          messageId={message.messageId}
          content={extractMessageContent(message)}
          renderButton={(props) => (
            <HoverButton
              onClick={props.onClick}
              title={props.title}
              icon={props.icon}
              isActive={props.isActive}
              isLast={isLast}
              dataTestId={isLast && !isCreatedByUser ? 'read-aloud-button' : undefined}
            />
          )}
        />
      )}

      {/* Copy Button */}
      <HoverButton
        onClick={handleCopy}
        title={
          isCopied ? localize('com_ui_copied_to_clipboard') : localize('com_ui_copy_to_clipboard')
        }
        icon={isCopied ? <CheckMark className="h-[18px] w-[18px]" /> : <Clipboard size="19" />}
        isLast={isLast}
        className={cn(
          'ml-0 flex items-center gap-1.5 text-xs',
          isSubmitting && isCreatedByUser
            ? 'group-hover:opacity-100 [@media(hover:hover)]:opacity-0'
            : '',
        )}
        dataTestId={!isCreatedByUser ? 'copy-response-button' : undefined}
      />

      {/* Edit Button — user messages only; assistant edit lives in the actions menu */}
      {isEditableEndpoint && isCreatedByUser && (
        <HoverButton
          id={`edit-${message.messageId}`}
          onClick={onEdit}
          title={localize('com_ui_edit')}
          icon={<EditIcon size="19" />}
          isActive={isEditing}
          isVisible={!hideEditButton}
          isDisabled={hideEditButton}
          isLast={isLast}
        />
      )}

      {/* Fork Button */}
      <Fork
        messageId={message.messageId}
        conversationId={conversation.conversationId}
        forkingSupported={forkingSupported}
        latestMessageId={latestMessageId}
        isLast={isLast}
        title={conversation.title}
      />

      {/* Regenerate Button */}
      {regenerateEnabled && (
        <HoverButton
          onClick={regenerate}
          title={localize('com_ui_regenerate')}
          icon={<RegenerateIcon size="19" />}
          isLast={isLast}
          dataTestId={isLast ? 'regenerate-generation-button' : undefined}
          className="active"
        />
      )}

      {/* Continue Button */}
      {continueSupported && (
        <HoverButton
          onClick={(e) => e && handleContinue(e)}
          title={localize('com_ui_continue')}
          icon={<ContinueIcon className="w-19 h-19 -rotate-180" />}
          isLast={isLast}
          dataTestId={isLast ? 'continue-generation-button' : undefined}
          className="active"
        />
      )}

      {/* Actions Menu — Fork submenu for both message types; Edit + feedback assistant-only */}
      <MessageActionsMenu
        messageId={message.messageId}
        isLast={isLast}
        isEditing={isEditing}
        canEdit={!isCreatedByUser && isEditableEndpoint && !hideEditButton}
        onEdit={onEdit}
        feedback={isCreatedByUser ? undefined : message.feedback}
        handleFeedback={isCreatedByUser ? undefined : handleFeedback}
        conversationId={conversation.conversationId}
        forkingSupported={forkingSupported}
        latestMessageId={latestMessageId}
        title={conversation.title}
      />
    </div>
  );
};

export default memo(HoverButtons);
