import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { RecoilRoot } from 'recoil';
import type { MutableSnapshot } from 'recoil';
import { ForkOptions } from 'librechat-data-provider';
import Fork from '../Fork';
import store from '~/store';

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

const renderFork = (
  props: Partial<React.ComponentProps<typeof Fork>> = {},
  init?: (snapshot: MutableSnapshot) => void,
) =>
  render(
    <RecoilRoot initializeState={init}>
      <Fork
        messageId="m1"
        conversationId="c1"
        forkingSupported={true}
        latestMessageId="latest"
        {...props}
      />
    </RecoilRoot>,
  );

describe('Fork (simplified single-action button)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('renders a single button with a native title (no popover menu)', () => {
    renderFork();
    const button = screen.getByRole('button', { name: 'com_ui_fork_duplicate_visible' });
    expect(button).toBeInTheDocument();
    expect(button).toHaveAttribute('title', 'com_ui_fork_duplicate_visible');
    // The old popover trigger label must not exist anymore.
    expect(screen.queryByLabelText('com_ui_fork_open_menu')).not.toBeInTheDocument();
  });

  it('forks the visible/direct path on a single click by default', () => {
    renderFork();
    fireEvent.click(screen.getByRole('button'));
    expect(mockMutate).toHaveBeenCalledTimes(1);
    expect(mockMutate).toHaveBeenCalledWith({
      messageId: 'm1',
      conversationId: 'c1',
      option: ForkOptions.DIRECT_PATH,
      splitAtTarget: false,
      latestMessageId: 'latest',
    });
  });

  it('prefixes the duplicated title from the source conversation title', () => {
    renderFork({ title: 'My Chat' });
    fireEvent.click(screen.getByRole('button'));
    expect(mockMutate).toHaveBeenCalledWith(
      expect.objectContaining({ newTitle: 'com_ui_fork_copy_title|My Chat' }),
    );
  });

  it('omits newTitle when the source conversation has no title', () => {
    renderFork({ title: '' });
    fireEvent.click(screen.getByRole('button'));
    expect(mockMutate).toHaveBeenCalledWith(
      expect.not.objectContaining({ newTitle: expect.anything() }),
    );
  });

  it('applies the configured default fork option and splitAtTarget from settings', () => {
    renderFork({}, ({ set }) => {
      set(store.forkSetting, ForkOptions.INCLUDE_BRANCHES);
      set(store.splitAtTarget, true);
    });
    fireEvent.click(screen.getByRole('button'));
    expect(mockMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        option: ForkOptions.INCLUDE_BRANCHES,
        splitAtTarget: true,
      }),
    );
  });

  it('keeps a scope-neutral tooltip/aria so it stays honest for every configured mode', () => {
    renderFork({}, ({ set }) => set(store.forkSetting, ForkOptions.INCLUDE_BRANCHES));
    const button = screen.getByRole('button', { name: 'com_ui_fork_duplicate_visible' });
    expect(button).toHaveAttribute('title', 'com_ui_fork_duplicate_visible');
    expect(button).toHaveAttribute('aria-label', 'com_ui_fork_duplicate_visible');
  });

  it('returns null when forking is unsupported', () => {
    const { container } = renderFork({ forkingSupported: false });
    expect(container).toBeEmptyDOMElement();
  });
});
