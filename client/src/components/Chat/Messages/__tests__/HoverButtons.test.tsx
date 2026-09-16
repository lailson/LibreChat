import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { RecoilRoot } from 'recoil';
import type { TConversation, TMessage } from 'librechat-data-provider';
import HoverButtons from '../HoverButtons';

/**
 * LabsChat guard: edit + thumbs up/down live in the ⋯ actions menu for assistant (AI)
 * messages — no inline edit there. The ⋯ menu is ALSO available on user messages (it
 * carries the Fork submenu), while user messages keep their inline edit button. Fails if
 * a merge reverts the menu split or re-narrows the menu to assistant-only.
 */

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useNavigateToConvo: () => ({ navigateToConvo: jest.fn() }),
  useGenerationsByLatest: () => ({
    hideEditButton: false,
    regenerateEnabled: false,
    continueSupported: false,
    forkingSupported: true,
    isEditableEndpoint: true,
  }),
}));

jest.mock('~/components/Conversations', () => ({
  Fork: () => null,
}));

jest.mock('../MessageForkMenu', () => ({
  __esModule: true,
  default: () => null,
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
  getCanCopy: jest.fn(() => true),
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

  it('user messages: inline edit present AND the ⋯ actions menu (Fork submenu)', () => {
    const { container } = renderBar(true);
    expect(container.querySelector('#edit-m1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_more_options' })).toBeInTheDocument();
  });
});
