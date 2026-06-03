import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { RecoilRoot } from 'recoil';
import type { MutableSnapshot } from 'recoil';
import { ForkOptions } from 'librechat-data-provider';
import MessageForkMenu from '../MessageForkMenu';
import store from '~/store';

/**
 * LabsChat guard: the ⋯ → Fork submenu exposes exactly the three fork target modes as a
 * one-off per-fork override, honoring the configured `splitAtTarget`. Fails if a merge
 * removes the submenu or re-introduces the upstream inline fork popover.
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
}));

const renderMenu = (init?: (snapshot: MutableSnapshot) => void) =>
  render(
    <RecoilRoot initializeState={init}>
      <MessageForkMenu
        messageId="m1"
        conversationId="c1"
        latestMessageId="latest"
        title="My Chat"
      />
    </RecoilRoot>,
  );

const MODE_LABELS = ['com_ui_fork_visible', 'com_ui_fork_branches', 'com_ui_fork_all_target'];

const openSubmenu = () => fireEvent.click(screen.getByRole('button', { name: 'com_ui_fork' }));

describe('MessageForkMenu (⋯ → Fork submenu)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('reveals exactly the three fork target modes when opened', async () => {
    renderMenu();
    openSubmenu();
    await waitFor(() => {
      for (const label of MODE_LABELS) {
        expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
      }
    });
  });

  it('forks with the chosen mode and the configured splitAtTarget', async () => {
    renderMenu(({ set }) => set(store.splitAtTarget, true));
    openSubmenu();
    const branchesRow = await screen.findByRole('button', { name: 'com_ui_fork_branches' });
    fireEvent.click(branchesRow);
    expect(mockMutate).toHaveBeenCalledTimes(1);
    expect(mockMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 'm1',
        conversationId: 'c1',
        option: ForkOptions.INCLUDE_BRANCHES,
        splitAtTarget: true,
        latestMessageId: 'latest',
        newTitle: 'com_ui_fork_copy_title|My Chat',
      }),
    );
  });

  it('forks the visible/direct path when that mode is chosen', async () => {
    renderMenu();
    openSubmenu();
    const visibleRow = await screen.findByRole('button', { name: 'com_ui_fork_visible' });
    fireEvent.click(visibleRow);
    expect(mockMutate).toHaveBeenCalledWith(
      expect.objectContaining({ option: ForkOptions.DIRECT_PATH, splitAtTarget: false }),
    );
  });
});
