import React, { createRef } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { RecoilRoot } from 'recoil';
import { DndProvider } from 'react-dnd';
import { dataService } from 'librechat-data-provider';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { CellMeasurerCache, List } from 'react-virtualized';
import type { TConversation } from 'librechat-data-provider';
import { useConversationsInfiniteQuery } from '~/data-provider/queries';
import Conversations from '../Conversations';
import store from '~/store';

/* The section resolves a conversation's project from the query cache, so the
 * tree needs a client even though the data hooks themselves are mocked. */
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
let mockActiveJobIds: string[] = [];
let mockListWidth = 300;
let mockWindowHeight = 600;

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return { ...actual, dataService: { ...actual.dataService, listConversations: jest.fn() } };
});

jest.mock('react-virtualized', () => {
  const actual = jest.requireActual('react-virtualized');
  return {
    ...actual,
    CellMeasurer: ({
      children,
    }: {
      children: (opts: { registerChild: () => void }) => React.ReactNode;
    }) => children({ registerChild: () => {} }),
    List: ({
      rowRenderer,
      rowCount,
      _deferredMeasurementCache,
    }: {
      rowRenderer: (opts: {
        index: number;
        key: string;
        style: object;
        parent: object;
      }) => React.ReactNode;
      rowCount: number;
      deferredMeasurementCache: CellMeasurerCache;
      [key: string]: unknown;
    }) => {
      return (
        <div data-testid="virtual-list" data-row-count={rowCount}>
          {Array.from({ length: rowCount }, (_, i) =>
            rowRenderer({ index: i, key: `row-${i}`, style: {}, parent: {} }),
          )}
        </div>
      );
    },
  };
});

jest.mock('~/store', () => {
  const { atom } = jest.requireActual('recoil');
  return {
    __esModule: true,
    default: {
      search: atom({ key: 'test-conversations-search', default: { query: '' } }),
    },
  };
});

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useElementSize: () => ({ ref: jest.fn(), width: mockListWidth, height: 600 }),
  useOuterScrollWindow: () => ({
    ref: jest.fn(),
    height: mockWindowHeight,
    scrollTop: 0,
    isOnScreen: () => true,
  }),
  TranslationKeys: {},
}));

jest.mock('@librechat/client', () => ({
  /* The section headers compose through the shared variant recipe. */
  buttonVariants: () => '',
  Spinner: () => <div data-testid="spinner" />,
  useMediaQuery: () => false,
  useToastContext: () => ({ showToast: jest.fn() }),
}));

jest.mock('~/data-provider', () => ({
  useActiveJobs: () => ({ data: { activeJobIds: mockActiveJobIds } }),
  useAssignConversationToProjectMutation: () => ({ mutate: jest.fn() }),
  usePinConversationMutation: () => ({ mutate: jest.fn() }),
}));

jest.mock('~/utils', () => ({
  groupConversations: jest.fn(jest.requireActual('~/utils/convos').groupConversations),
  cn: (...args: unknown[]) => args.filter(Boolean).join(' '),
}));

jest.mock('../Convo', () => ({
  __esModule: true,
  default: ({ conversation }: { conversation: TConversation }) => (
    <div data-testid="convo">{conversation.title}</div>
  ),
}));

const pinnedConvo = {
  conversationId: 'pinned-1',
  title: 'Pinned Chat',
  pinned: true,
  endpoint: 'openAI',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
} as TConversation;

describe('Conversations: live running order', () => {
  const containerRef = createRef<List>();
  const newer = {
    conversationId: 'newer',
    title: 'Newer idle chat',
    createdAt: '2026-09-26T00:00:00.000Z',
    updatedAt: '2026-09-26T00:00:00.000Z',
  } as TConversation;
  const running = {
    conversationId: 'running',
    title: 'Older running chat',
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
  } as TConversation;

  afterEach(() => {
    mockActiveJobIds = [];
    mockListWidth = 300;
    mockWindowHeight = 600;
  });

  it('waits for both dimensions before mounting measured rows and keeps the outer anchor', () => {
    const conversations = [newer, running];
    const renderList = () => (
      <QueryClientProvider client={queryClient}>
        <DndProvider backend={HTML5Backend}>
          <RecoilRoot>
            <Conversations
              conversations={conversations}
              moveToTop={jest.fn()}
              toggleNav={jest.fn()}
              containerRef={containerRef}
              loadMoreConversations={jest.fn()}
              isLoading={false}
              isSearchLoading={false}
              isChatsExpanded={true}
              setIsChatsExpanded={jest.fn()}
              scrollViewport={null}
              scrollContent={null}
            />
          </RecoilRoot>
        </DndProvider>
      </QueryClientProvider>
    );
    mockListWidth = 0;
    mockWindowHeight = 0;
    const view = render(renderList());
    expect(screen.queryByTestId('virtual-list')).not.toBeInTheDocument();
    mockListWidth = 300;
    view.rerender(renderList());
    expect(screen.queryByTestId('virtual-list')).not.toBeInTheDocument();
    mockWindowHeight = 1;
    view.rerender(renderList());
    expect(screen.getByTestId('virtual-list')).toBeInTheDocument();
    expect(screen.getAllByTestId('convo')).toHaveLength(2);
  });

  it('promotes and restores a chat without changing its paged input', () => {
    const conversations = [newer, running];
    const renderList = () => (
      <QueryClientProvider client={queryClient}>
        <DndProvider backend={HTML5Backend}>
          <RecoilRoot>
            <Conversations
              conversations={conversations}
              moveToTop={jest.fn()}
              toggleNav={jest.fn()}
              containerRef={containerRef}
              loadMoreConversations={jest.fn()}
              isLoading={false}
              isSearchLoading={false}
              isChatsExpanded={true}
              setIsChatsExpanded={jest.fn()}
              scrollViewport={null}
              scrollContent={null}
            />
          </RecoilRoot>
        </DndProvider>
      </QueryClientProvider>
    );
    const rowOrder = () => screen.getAllByTestId('convo').map((row) => row.textContent);

    const view = render(renderList());
    const groupConversationsMock = jest.requireMock('~/utils').groupConversations as jest.Mock;
    groupConversationsMock.mockClear();
    expect(rowOrder()).toEqual(['Newer idle chat', 'Older running chat']);
    expect(screen.queryByRole('heading', { name: 'com_a11y_chats_running_section' })).toBeNull();

    mockActiveJobIds = ['running'];
    view.rerender(renderList());
    expect(
      screen.getByRole('heading', { name: 'com_a11y_chats_running_section' }),
    ).toBeInTheDocument();
    expect(rowOrder()).toEqual(['Older running chat', 'Newer idle chat']);
    expect(groupConversationsMock).not.toHaveBeenCalled();

    mockActiveJobIds = ['running'];
    view.rerender(renderList());
    expect(groupConversationsMock).not.toHaveBeenCalled();
    expect(rowOrder()).toEqual(['Older running chat', 'Newer idle chat']);

    mockActiveJobIds = [];
    view.rerender(renderList());
    expect(screen.queryByRole('heading', { name: 'com_a11y_chats_running_section' })).toBeNull();
    expect(rowOrder()).toEqual(['Newer idle chat', 'Older running chat']);
    expect(conversations).toEqual([newer, running]);
  });
});

describe('Conversations: pinned chats live in PinnedSection', () => {
  const containerRef = createRef<List>();

  const renderConversations = (conversations: TConversation[], searchQuery = '') =>
    render(
      <QueryClientProvider client={queryClient}>
        <DndProvider backend={HTML5Backend}>
          <RecoilRoot
            initializeState={({ set }) => {
              set(store.search, {
                query: searchQuery,
                enabled: true,
                debouncedQuery: searchQuery,
                isSearching: true,
                isTyping: false,
              });
            }}
          >
            <Conversations
              conversations={conversations}
              moveToTop={jest.fn()}
              toggleNav={jest.fn()}
              containerRef={containerRef}
              loadMoreConversations={jest.fn()}
              isLoading={false}
              isSearchLoading={false}
              isChatsExpanded={true}
              setIsChatsExpanded={jest.fn()}
              scrollViewport={null}
              scrollContent={null}
            />
          </RecoilRoot>
        </DndProvider>
      </QueryClientProvider>,
    );

  it('does not render a pinned header inside the chats list', () => {
    const { queryByText, queryByTestId } = renderConversations([pinnedConvo]);
    expect(queryByText('com_ui_pinned')).not.toBeInTheDocument();
    expect(queryByTestId('convo')).not.toBeInTheDocument();
  });

  it('shows pinned search matches in Chats while the Pinned section is hidden', () => {
    renderConversations([pinnedConvo, pinnedConvo], 'Pinned Chat');

    expect(screen.getAllByTestId('convo')).toHaveLength(1);
    expect(screen.getByTestId('convo')).toHaveTextContent('Pinned Chat');
    expect(screen.queryByText('com_ui_no_search_results')).not.toBeInTheDocument();
  });

  it('keeps running matches promoted when search includes pinned chats', () => {
    mockActiveJobIds = ['running'];
    const running = {
      ...pinnedConvo,
      conversationId: 'running',
      title: 'Running match',
      pinned: false,
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as TConversation;

    try {
      renderConversations([pinnedConvo, running], 'match');

      expect(screen.getAllByTestId('convo').map((row) => row.textContent)).toEqual([
        'Running match',
        'Pinned Chat',
      ]);
      expect(
        screen.getByRole('heading', { name: 'com_a11y_chats_running_section' }),
      ).toBeInTheDocument();
    } finally {
      mockActiveJobIds = [];
    }
  });

  it('does not render a duplicate new chat button in the chats header', () => {
    const { queryByRole } = renderConversations([]);
    expect(queryByRole('button', { name: 'com_ui_new_chat' })).not.toBeInTheDocument();
  });
});

describe('Conversations: all-pin pages still paginate', () => {
  const containerRef = createRef<List>();

  const renderList = ({
    conversations,
    loadMoreConversations,
    isChatsExpanded = true,
    isLoading = false,
    isError = false,
    onRetry,
    hasNextPage = false,
  }: {
    conversations: TConversation[];
    loadMoreConversations: () => void;
    isChatsExpanded?: boolean;
    isLoading?: boolean;
    isError?: boolean;
    onRetry?: () => void;
    hasNextPage?: boolean;
  }) =>
    render(
      <QueryClientProvider client={queryClient}>
        <DndProvider backend={HTML5Backend}>
          <RecoilRoot>
            <Conversations
              conversations={conversations}
              moveToTop={jest.fn()}
              toggleNav={jest.fn()}
              containerRef={containerRef}
              loadMoreConversations={loadMoreConversations}
              isLoading={isLoading}
              isSearchLoading={false}
              isError={isError}
              onRetry={onRetry}
              isChatsExpanded={isChatsExpanded}
              setIsChatsExpanded={jest.fn()}
              hasNextPage={hasNextPage}
              scrollViewport={null}
              scrollContent={null}
            />
          </RecoilRoot>
        </DndProvider>
      </QueryClientProvider>,
    );

  it('requests another page when grouping leaves the chats list empty', () => {
    const loadMoreConversations = jest.fn();
    renderList({ conversations: [pinnedConvo], loadMoreConversations });
    expect(loadMoreConversations).toHaveBeenCalled();
  });

  it('does not show no chats when a drained unfiltered page contains only pinned rows', () => {
    renderList({
      conversations: [pinnedConvo],
      loadMoreConversations: jest.fn(),
      hasNextPage: false,
    });

    expect(screen.queryByText('com_ui_no_chats')).not.toBeInTheDocument();
  });

  it('does not request another page while chats are collapsed', () => {
    const loadMoreConversations = jest.fn();
    renderList({
      conversations: [pinnedConvo],
      loadMoreConversations,
      isChatsExpanded: false,
    });
    expect(loadMoreConversations).not.toHaveBeenCalled();
  });

  it('does not request another page while a fetch is already in flight', () => {
    const loadMoreConversations = jest.fn();
    renderList({
      conversations: [pinnedConvo],
      loadMoreConversations,
      isLoading: true,
    });
    expect(loadMoreConversations).not.toHaveBeenCalled();
  });

  it('does not retry when an empty-page fetch fails without new data', () => {
    const loadMoreConversations = jest.fn();
    const conversations = [pinnedConvo];
    const { rerender } = renderList({ conversations, loadMoreConversations });
    expect(loadMoreConversations).toHaveBeenCalledTimes(1);

    rerender(
      <QueryClientProvider client={queryClient}>
        <DndProvider backend={HTML5Backend}>
          <RecoilRoot>
            <Conversations
              conversations={conversations}
              moveToTop={jest.fn()}
              toggleNav={jest.fn()}
              containerRef={containerRef}
              loadMoreConversations={loadMoreConversations}
              isLoading={true}
              isSearchLoading={false}
              isChatsExpanded={true}
              setIsChatsExpanded={jest.fn()}
              scrollViewport={null}
              scrollContent={null}
            />
          </RecoilRoot>
        </DndProvider>
      </QueryClientProvider>,
    );
    rerender(
      <QueryClientProvider client={queryClient}>
        <DndProvider backend={HTML5Backend}>
          <RecoilRoot>
            <Conversations
              conversations={conversations}
              moveToTop={jest.fn()}
              toggleNav={jest.fn()}
              containerRef={containerRef}
              loadMoreConversations={loadMoreConversations}
              isLoading={false}
              isSearchLoading={false}
              isChatsExpanded={true}
              setIsChatsExpanded={jest.fn()}
              scrollViewport={null}
              scrollContent={null}
            />
          </RecoilRoot>
        </DndProvider>
      </QueryClientProvider>,
    );

    expect(loadMoreConversations).toHaveBeenCalledTimes(1);
  });
});

describe('Conversations: cursor history', () => {
  const listConversations = jest.mocked(dataService.listConversations);
  const recent = Array.from({ length: 25 }, (_, index) => ({
    conversationId: `recent-${index}`,
    title: `Recent chat ${index}`,
    createdAt: '2026-10-29T10:00:00.000Z',
    updatedAt: '2026-10-29T10:00:00.000Z',
  })) as TConversation[];
  const older = {
    conversationId: 'older',
    title: 'Chat from last month',
    createdAt: '2026-09-15T10:00:00.000Z',
    updatedAt: '2026-09-15T10:00:00.000Z',
  } as TConversation;

  function History({ search }: { search?: string }) {
    const query = useConversationsInfiniteQuery({ search }, { retry: false });
    return (
      <Conversations
        conversations={query.data?.pages.flatMap((page) => page.conversations) ?? []}
        moveToTop={() => {}}
        toggleNav={() => {}}
        containerRef={createRef<List>()}
        loadMoreConversations={() => {
          if (query.hasNextPage && !query.isFetching) void query.fetchNextPage();
        }}
        isLoading={query.isLoading || query.isFetchingNextPage}
        isSearchLoading={false}
        isChatsExpanded={true}
        setIsChatsExpanded={() => {}}
        hasNextPage={query.hasNextPage}
        isError={query.isError}
        onRetry={() => {
          void query.refetch();
        }}
        scrollViewport={null}
        scrollContent={null}
      />
    );
  }

  function setup(search?: string) {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, cacheTime: 0 } },
      logger: { log: console.log, warn: console.warn, error: () => {} },
    });
    return render(
      <QueryClientProvider client={client}>
        <DndProvider backend={HTML5Backend}>
          <RecoilRoot>
            <History search={search} />
          </RecoilRoot>
        </DndProvider>
      </QueryClientProvider>,
    );
  }

  beforeEach(() => {
    listConversations.mockReset();
  });

  it('loads older days after the first 25 chats on demand, keeping existing rows', async () => {
    listConversations
      .mockResolvedValueOnce({ conversations: recent, nextCursor: 'older-cursor' })
      .mockResolvedValueOnce({ conversations: [older], nextCursor: null });
    setup();
    await screen.findByText('Recent chat 24');
    expect(listConversations).toHaveBeenCalledTimes(1);
    expect(listConversations.mock.calls[0][0]).toMatchObject({ cursor: undefined });
    expect(listConversations.mock.calls[0][0]).not.toHaveProperty('pageSize');
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_load_more' }));
    await screen.findByText('Chat from last month');
    expect(screen.getAllByTestId('convo')).toHaveLength(26);
    expect(listConversations.mock.calls[1][0]).toMatchObject({ cursor: 'older-cursor' });
    expect(screen.queryByRole('button', { name: 'com_ui_load_more' })).not.toBeInTheDocument();
  });

  it('disables pagination while the next page is loading', async () => {
    let completePage!: (page: { conversations: TConversation[]; nextCursor: null }) => void;
    listConversations
      .mockResolvedValueOnce({ conversations: recent, nextCursor: 'older-cursor' })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            completePage = resolve;
          }),
      );
    setup();
    await screen.findByText('Recent chat 24');
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_load_more' }));
    const loading = await screen.findByRole('button', { name: 'com_ui_loading' });
    expect(loading).toBeDisabled();
    fireEvent.click(loading);
    expect(listConversations).toHaveBeenCalledTimes(2);
    completePage({ conversations: [older], nextCursor: null });
    expect(await screen.findByText('Chat from last month')).toBeInTheDocument();
  });

  it('shows an empty state after an exhausted empty response', async () => {
    listConversations.mockResolvedValue({ conversations: [], nextCursor: null });
    setup();
    expect(await screen.findByText('com_ui_no_chats')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'com_ui_load_more' })).not.toBeInTheDocument();
    expect(listConversations).toHaveBeenCalledTimes(1);
  });

  it('shows an initial error and retries without presenting it as an empty history', async () => {
    listConversations
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ conversations: [older], nextCursor: null });
    setup();
    expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_chats_load_error');
    expect(screen.queryByText('com_ui_no_chats')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
    expect(await screen.findByText('Chat from last month')).toBeInTheDocument();
  });

  it('retains loaded rows on a later failure and retries the same search cursor', async () => {
    listConversations
      .mockResolvedValueOnce({ conversations: recent, nextCursor: 'search-cursor' })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ conversations: [older], nextCursor: null });
    setup('quarterly');
    await screen.findByText('Recent chat 24');
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_load_more' }));
    await screen.findByRole('alert');
    expect(screen.getAllByTestId('convo')).toHaveLength(25);
    expect(listConversations).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
    await screen.findByText('Chat from last month');
    await waitFor(() => expect(listConversations).toHaveBeenCalledTimes(3));
    expect(listConversations.mock.calls[2][0]).toMatchObject({
      search: 'quarterly',
      cursor: 'search-cursor',
    });
  });
});
