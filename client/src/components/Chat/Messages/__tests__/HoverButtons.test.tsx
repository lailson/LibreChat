import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { RecoilRoot } from 'recoil';
import type { TConversation, TMessage } from 'librechat-data-provider';
import HoverButtons from '../HoverButtons';

/**
 * LabsChat guard: assistant (AI) messages no longer show the inline edit button —
 * edit + thumbs up/down live in the ⋯ actions menu. User messages keep inline
 * edit and have no actions menu. Fails if a merge reverts this split.
 */

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useGenerationsByLatest: () => ({
    hideEditButton: false,
    regenerateEnabled: false,
    continueSupported: false,
    forkingSupported: false,
    isEditableEndpoint: true,
  }),
}));

jest.mock('~/components/Conversations', () => ({
  Fork: () => null,
}));

jest.mock('../MessageAudio', () => {
  const react = jest.requireActual('react');
  return { __esModule: true, default: () => react.createElement('div') };
});

const baseProps = {
  index: 0,
  isEditing: false,
  enterEdit: jest.fn(),
  copyToClipboard: jest.fn(),
  conversation: { conversationId: 'c1', endpoint: 'openAI', title: 't' } as TConversation,
  isSubmitting: false,
  regenerate: jest.fn(),
  handleContinue: jest.fn(),
  latestMessageId: 'm1',
  isLast: true,
  handleFeedback: jest.fn(),
};

const renderBar = (isCreatedByUser: boolean) =>
  render(
    <RecoilRoot>
      <HoverButtons
        {...baseProps}
        message={{ messageId: 'm1', isCreatedByUser, error: false } as TMessage}
      />
    </RecoilRoot>,
  );

describe('HoverButtons (LabsChat: edit + feedback in the actions menu for AI)', () => {
  it('assistant messages: no inline edit button, shows the ⋯ actions menu', () => {
    const { container } = renderBar(false);
    expect(container.querySelector('#edit-m1')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_more_options' })).toBeInTheDocument();
  });

  it('user messages: inline edit present, no actions menu', () => {
    const { container } = renderBar(true);
    expect(container.querySelector('#edit-m1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'com_ui_more_options' })).not.toBeInTheDocument();
  });
});
