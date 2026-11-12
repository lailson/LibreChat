import React from 'react';
import { RecoilRoot } from 'recoil';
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
}));

jest.mock('~/Providers', () => ({
  useActivePanel: () => ({ active: 'conversations', setActive: jest.fn() }),
  resolveActivePanel: () => 'conversations',
  DEFAULT_PANEL: 'conversations',
}));

/** Stands in for Enter on the real field, whose own spec covers the keyboard. */
/** The drawer's close path; its slide cadence has its own spec. */
const mockSetSidebarOpen = jest.fn();
jest.mock('~/hooks/Nav/useSidebarToggle', () => ({
  __esModule: true,
  default: () => ({ setSidebarOpen: mockSetSidebarOpen, toggleSidebar: jest.fn() }),
}));

jest.mock('~/components/Nav/SearchBar', () => ({
  __esModule: true,
  default: ({ onSubmit }: { onSubmit?: () => void }) => (
    <button type="button" data-testid="search-bar" onClick={() => onSubmit?.()} />
  ),
}));

/** The heavy reset itself is the unit under order-test; only the navigation
 *  internals below useNewChat are stubbed. */
const mockNewConversation = jest.fn();
jest.mock('~/hooks/useNewConvo', () => ({
  __esModule: true,
  default: () => ({ newConversation: mockNewConversation }),
}));

import BottomBar from '../BottomBar';
import store from '~/store';

const links = [] as NavLink[];
let queryClient: QueryClient;

describe('mobile bottom bar — new chat ordering', () => {
  beforeEach(() => {
    queryClient = new QueryClient();
    jest.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
  });

  /**
   * The drawer close must start BEFORE the conversation reset: run
   * synchronously, the reset's cache clearing and navigation flush in the
   * tap's task and stall the slide's first frame. The reset rides the
   * close's `afterSlide` callback instead.
   */
  it('closes the drawer first and defers the conversation reset to afterSlide', () => {
    const order: string[] = [];
    let afterSlide: (() => void) | undefined;
    mockSetSidebarOpen.mockImplementation((_next: boolean, callback?: () => void) => {
      order.push('close');
      afterSlide = callback;
    });
    mockNewConversation.mockImplementation(() => {
      order.push('reset');
    });

    render(
      <QueryClientProvider client={queryClient}>
        <RecoilRoot>
          <BottomBar links={links} />
        </RecoilRoot>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByTestId('nav-new-chat-fab'));

    expect(order).toEqual(['close']);
    expect(afterSlide).toBeDefined();

    act(() => afterSlide?.());
    expect(order).toEqual(['close', 'reset']);
  });

  it('leaves modified clicks to the browser (new tab)', () => {
    render(
      <QueryClientProvider client={queryClient}>
        <RecoilRoot>
          <BottomBar links={links} />
        </RecoilRoot>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByTestId('nav-new-chat-fab'), { ctrlKey: true });

    expect(mockSetSidebarOpen).not.toHaveBeenCalled();
    expect(mockNewConversation).not.toHaveBeenCalled();
  });
});

describe('mobile bottom bar — message search', () => {
  beforeEach(() => {
    queryClient = new QueryClient();
    jest.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
  });

  const renderBar = (enabled: boolean) =>
    render(
      <QueryClientProvider client={queryClient}>
        <RecoilRoot
          initializeState={({ set }) => set(store.search, (prev) => ({ ...prev, enabled }))}
        >
          <BottomBar links={links} />
        </RecoilRoot>
      </QueryClientProvider>,
    );

  /** The results live on `/search`, behind the drawer: submitting closes it,
   *  with no deferred work — there is no conversation to reset. */
  it('closes the drawer when a search is submitted', () => {
    renderBar(true);

    fireEvent.click(screen.getByTestId('search-bar'));

    expect(mockSetSidebarOpen).toHaveBeenCalledTimes(1);
    expect(mockSetSidebarOpen).toHaveBeenCalledWith(false);
    expect(mockNewConversation).not.toHaveBeenCalled();
  });

  /** Search disabled by the tenant: the new chat takes the whole row. */
  it('renders no field when search is disabled', () => {
    renderBar(false);

    expect(screen.queryByTestId('search-bar')).toBeNull();
    expect(screen.getByTestId('nav-new-chat-fab')).toBeInTheDocument();
  });
});
