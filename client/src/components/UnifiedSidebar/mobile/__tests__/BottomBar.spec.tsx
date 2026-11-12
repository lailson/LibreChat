import React from 'react';
import { RecoilRoot, useRecoilValue } from 'recoil';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, fireEvent } from '@testing-library/react';
import type { NavLink } from '~/common';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('~/hooks/useKeyboardShortcuts', () => ({
  useShortcutAriaKey: () => 'Meta+Shift+O',
}));

jest.mock('@librechat/client', () => ({
  Button: ({
    children,
    asChild: _asChild,
    ...props
  }: {
    children: React.ReactNode;
    asChild?: boolean;
  }) => <div {...props}>{children}</div>,
  /** The real `useNewChat` pulls the file-deletion mutation, which reads the toast context. */
  useToastContext: () => ({ showToast: jest.fn() }),
  /** The bar only mounts in the phone drawer; the real `useSidebarToggle` reads this. */
  useMediaQuery: () => true,
}));

jest.mock('~/Providers', () => ({
  useActivePanel: () => ({ active: 'conversations', setActive: jest.fn() }),
  resolveActivePanel: () => 'conversations',
  DEFAULT_PANEL: 'conversations',
}));

/** Stands in for Enter on the real field, whose own spec covers the keyboard. */
jest.mock('~/components/Nav/SearchBar', () => ({
  __esModule: true,
  default: ({ onSubmit }: { onSubmit?: () => void }) => (
    <button type="button" data-testid="search-bar" onClick={() => onSubmit?.()} />
  ),
}));

/** The real `useNewChat` runs; only the navigation internals below it are stubbed. */
const mockNewConversation = jest.fn();
jest.mock('~/hooks/useNewConvo', () => ({
  __esModule: true,
  default: () => ({ newConversation: mockNewConversation }),
}));

import BottomBar from '../BottomBar';
import store from '~/store';

const links = [] as NavLink[];
let queryClient: QueryClient;

/** Reads the drawer's atom, which the real `useSidebarToggle` writes. */
function DrawerState() {
  return <span data-testid="drawer-open">{String(useRecoilValue(store.sidebarExpanded))}</span>;
}

const renderBar = (search: boolean) =>
  render(
    <QueryClientProvider client={queryClient}>
      <RecoilRoot
        initializeState={({ set }) => {
          set(store.sidebarExpanded, true);
          set(store.search, (prev) => ({ ...prev, enabled: search }));
        }}
      >
        <BottomBar links={links} />
        <DrawerState />
      </RecoilRoot>
    </QueryClientProvider>,
  );

const drawerOpen = () => screen.getByTestId('drawer-open').textContent;

describe('mobile bottom bar', () => {
  beforeEach(() => {
    queryClient = new QueryClient();
    jest.clearAllMocks();
    /** The drawer atom persists; a closed state left by the last case would
     *  override this one's open start. */
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
  });

  /** The reset waits past a paint: run in the tap's task, its commit on a
   *  large conversation would delay the frame where the slide begins. */
  it('closes the drawer first and starts the new chat after a paint', () => {
    jest.useFakeTimers();
    try {
      renderBar(false);

      fireEvent.click(screen.getByTestId('nav-new-chat-fab'));

      expect(drawerOpen()).toBe('false');
      expect(mockNewConversation).not.toHaveBeenCalled();

      act(() => {
        jest.advanceTimersByTime(50);
      });
      expect(mockNewConversation).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('leaves modified clicks to the browser (new tab)', () => {
    jest.useFakeTimers();
    renderBar(false);

    fireEvent.click(screen.getByTestId('nav-new-chat-fab'), { ctrlKey: true });
    act(() => {
      jest.advanceTimersByTime(50);
    });
    jest.useRealTimers();

    expect(drawerOpen()).toBe('true');
    expect(mockNewConversation).not.toHaveBeenCalled();
  });

  /** The results live on `/search`, behind the drawer: submitting closes it,
   *  and there is no conversation to reset. */
  it('closes the drawer when a search is submitted', () => {
    renderBar(true);

    fireEvent.click(screen.getByTestId('search-bar'));

    expect(drawerOpen()).toBe('false');
    expect(mockNewConversation).not.toHaveBeenCalled();
  });

  /** Search disabled by the tenant: the new chat takes the whole row. */
  it('renders no field when search is disabled', () => {
    renderBar(false);

    expect(screen.queryByTestId('search-bar')).toBeNull();
    expect(screen.getByTestId('nav-new-chat-fab')).toBeInTheDocument();
  });
});
