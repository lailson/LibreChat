import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { RecoilRoot } from 'recoil';
import { ForkOptions } from 'librechat-data-provider';
import MessageActionsMenu from '../MessageActionsMenu';

/**
 * LabsChat guard: the ⋯ actions menu hosts the "Copy to new chat" submenu (fork) for any
 * message with forking supported, the menu self-collapses when there's nothing to show,
 * and opening the submenu keeps the parent menu mounted (its keep-open guard whitelists
 * `[data-submenu-popover]`). Fails if a merge drops the submenu wiring or re-narrows the menu.
 */

const mockMutate = jest.fn();

jest.mock('~/data-provider', () => ({
  __esModule: true,
  useForkConvoMutation: () => ({ mutate: mockMutate }),
}));

jest.mock('~/hooks', () => ({
  __esModule: true,
  useLocalize: () => (key: string, opts?: { 0?: string }) =>
    opts?.[0] != null ? `${key}|${opts[0]}` : key,
  useNavigateToConvo: () => ({ navigateToConvo: jest.fn() }),
}));

jest.mock('@librechat/client', () => ({
  __esModule: true,
  useToastContext: () => ({ showToast: jest.fn() }),
  EditIcon: () => null,
  ThumbUpIcon: () => null,
  ThumbDownIcon: () => null,
  Button: () => null,
  OGDialog: () => null,
  OGDialogContent: () => null,
  OGDialogTitle: () => null,
}));

const baseProps = {
  messageId: 'm1',
  isLast: true,
  isEditing: false,
  canEdit: false,
  onEdit: jest.fn(),
  conversationId: 'c1',
  forkingSupported: true,
  latestMessageId: 'latest',
  title: 'My Chat',
};

const renderMenu = (
  props: Partial<Omit<typeof baseProps, 'conversationId'>> & {
    conversationId?: string | null;
  } = {},
) =>
  render(
    <RecoilRoot>
      <MessageActionsMenu {...baseProps} {...props} />
    </RecoilRoot>,
  );

const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'com_ui_more_options' }));

describe('MessageActionsMenu (⋯) — fork submenu wiring', () => {
  beforeEach(() => jest.clearAllMocks());

  it('renders nothing when there is no edit, feedback, or fork action', () => {
    const { container } = renderMenu({ forkingSupported: false, conversationId: null });
    expect(container).toBeEmptyDOMElement();
  });

  it('opens the menu and reveals the "Copy to new chat" fork row', async () => {
    renderMenu();
    openMenu();
    expect(await screen.findByRole('button', { name: 'com_ui_fork' })).toBeInTheDocument();
  });

  it('keeps the parent menu mounted while the submenu is open and dispatches the fork', async () => {
    renderMenu();
    openMenu();
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_fork' }));

    const branchesRow = await screen.findByRole('button', { name: 'com_ui_fork_branches' });
    // Parent fork row is still present — opening the submenu did not collapse the parent menu.
    expect(screen.getByRole('button', { name: 'com_ui_fork' })).toBeInTheDocument();

    fireEvent.click(branchesRow);
    expect(mockMutate).toHaveBeenCalledTimes(1);
    expect(mockMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 'm1',
        conversationId: 'c1',
        option: ForkOptions.INCLUDE_BRANCHES,
        latestMessageId: 'latest',
        newTitle: 'com_ui_fork_copy_title|My Chat',
      }),
    );
  });
});
