import { act, fireEvent, render, screen } from '@testing-library/react';

type SearchState = {
  query: string;
  debouncedQuery: string;
  isTyping: boolean;
  enabled: boolean;
};

const initialState = (): SearchState => ({
  query: '',
  debouncedQuery: '',
  isTyping: false,
  enabled: true,
});

let mockSearchState = initialState();

const mockSetSearchState = jest.fn((update: SearchState | ((prev: SearchState) => SearchState)) => {
  mockSearchState = typeof update === 'function' ? update(mockSearchState) : update;
});

jest.mock('recoil', () => ({
  useRecoilState: () => [mockSearchState, mockSetSearchState],
}));

let mockPathname = '/c/new';
let mockLocationState: unknown = null;
const mockNavigate = jest.fn();
jest.mock('react-router-dom', () => ({
  useLocation: () => ({ pathname: mockPathname, state: mockLocationState }),
  useNavigate: () => mockNavigate,
}));

const newQueryClient = () => ({ removeQueries: jest.fn(), invalidateQueries: jest.fn() });

let mockQueryClient = newQueryClient();

jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => mockQueryClient,
}));

const mockNewConversation = jest.fn();
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useNewConvo: () => ({ newConversation: mockNewConversation }),
}));

jest.mock('~/hooks/useKeyboardShortcuts', () => ({
  useShortcutAriaKey: () => 'Meta+/',
}));

jest.mock('~/store', () => ({
  __esModule: true,
  default: { search: 'search' },
}));

jest.mock('~/utils', () => ({
  cn: (...classes: unknown[]) => classes.filter(Boolean).join(' '),
  isImeEnter: jest.requireActual('~/utils/ime').isImeEnter,
}));

import SearchBar from '../SearchBar';

const input = () => screen.getByTestId('nav-search-input') as HTMLInputElement;

const type = (value: string) => fireEvent.change(input(), { target: { value } });

const settle = () =>
  act(() => {
    jest.advanceTimersByTime(1000);
  });

/**
 * The field is mounted in two places — the list on a pointer device, the
 * drawer's bottom bar on touch — so crossing the breakpoint mid-search destroys
 * one instance and builds another against the same shared search state.
 */
describe('SearchBar across a breakpoint remount', () => {
  afterEach(() => {
    mockSearchState = initialState();
    mockQueryClient = newQueryClient();
    mockSetSearchState.mockClear();
  });

  describe('what the arriving instance shows', () => {
    it('shows the active query when mounted fresh', () => {
      mockSearchState = { ...mockSearchState, query: 'mobile nav', debouncedQuery: 'mobile nav' };

      render(<SearchBar />);

      expect(input().value).toBe('mobile nav');
    });

    it('offers the clear affordance for a query it inherited', () => {
      mockSearchState = { ...mockSearchState, query: 'mobile nav', debouncedQuery: 'mobile nav' };

      render(<SearchBar />);

      expect(screen.getByLabelText('com_ui_clear_search')).toBeEnabled();
    });

    it('starts empty when no search is active', () => {
      render(<SearchBar />);

      expect(input().value).toBe('');
    });
  });

  describe('what the departing instance owes the search state', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    /** Without this the cases below could pass on a debounce that never fires. */
    it('commits the typed query once typing settles', () => {
      render(<SearchBar />);

      type('mobile nav');
      settle();

      expect(mockSearchState.debouncedQuery).toBe('mobile nav');
    });

    /** The flush must be bound to unmount, not to the debounce being rebuilt. */
    it('keeps its pending query when its dependencies are rebuilt mid-keystroke', () => {
      const { rerender } = render(<SearchBar />);

      type('mobile nav');
      mockQueryClient = newQueryClient();
      rerender(<SearchBar />);
      settle();

      expect(mockSearchState.debouncedQuery).toBe('mobile nav');
    });

    /**
     * Switching panels drops the bottom bar's field with no replacement, so a
     * discarded commit would leave results stale and `isTyping` stuck on.
     */
    it('publishes its pending query on the way out', () => {
      const { unmount } = render(<SearchBar />);

      type('mobile nav');
      unmount();

      expect(mockSearchState.debouncedQuery).toBe('mobile nav');
      expect(mockSearchState.isTyping).toBe(false);
    });

    /**
     * The original defect: a timer surviving its instance and landing on top of
     * whatever the replacement field has since typed. Flushing at unmount is
     * synchronous, so the later edit is always last.
     */
    it('cannot overwrite what the field replacing it typed', () => {
      const { unmount } = render(<SearchBar />);

      type('mobile nav');
      unmount();

      render(<SearchBar />);
      type('full width');
      settle();

      expect(mockSearchState.debouncedQuery).toBe('full width');
    });

    it('leaves a settled query alone on arrival', () => {
      mockSearchState = {
        ...mockSearchState,
        query: 'mobile nav',
        debouncedQuery: 'mobile nav',
      };

      render(<SearchBar />);
      settle();

      expect(mockSetSearchState).not.toHaveBeenCalled();
    });

    it('drops its pending query when the field is cleared', () => {
      render(<SearchBar />);

      type('mobile nav');
      fireEvent.click(screen.getByLabelText('com_ui_clear_search'));
      settle();

      expect(mockSearchState.debouncedQuery).toBe('');
    });

    /** A cleared field has nothing pending, so leaving must not resurrect it. */
    it('publishes nothing after the field was cleared', () => {
      const { unmount } = render(<SearchBar />);

      type('mobile nav');
      fireEvent.click(screen.getByLabelText('com_ui_clear_search'));
      unmount();

      expect(mockSearchState.debouncedQuery).toBe('');
    });
  });
});

/**
 * The drawer's field hides the message results it produces: they render on
 * `/search`, behind the drawer. `onSubmit` is how the drawer learns to get out
 * of the way; the desktop field passes none and must keep ignoring Enter.
 */
describe('SearchBar submit', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    mockSearchState = initialState();
    mockQueryClient = newQueryClient();
    mockSetSearchState.mockClear();
    mockNavigate.mockClear();
    mockNewConversation.mockClear();
    mockPathname = '/c/new';
    mockLocationState = null;
  });

  const pressEnter = () => fireEvent.keyDown(input(), { key: 'Enter', code: 'Enter' });

  /** Reopened mid-search on a conversation: the field shows the stored query,
   *  no keystroke ran `onChange`, so the submit is what routes to the results. */
  it('routes an inherited query to the results before handing off', () => {
    mockSearchState = { ...mockSearchState, query: 'mobile nav', debouncedQuery: 'mobile nav' };
    mockPathname = '/c/abc';
    const onSubmit = jest.fn(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/search', { state: { searchPushed: true } });
    });
    render(<SearchBar isSmallScreen={true} onSubmit={onSubmit} />);

    pressEnter();

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  /** On a phone, back from the results has to land on the conversation the
   *  search started from, so entering them pushes; typing on keeps the one entry. */
  it('pushes the results route once on a phone when typing starts elsewhere', () => {
    const { rerender } = render(<SearchBar isSmallScreen={true} />);

    type('m');
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith('/search', { state: { searchPushed: true } });

    /** The router would re-render on the new location; the mock needs a nudge. */
    mockPathname = '/search';
    rerender(<SearchBar isSmallScreen={true} />);
    type('mo');
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });

  /** The rail stays on screen on desktop: every search-and-clear cycle pushing
   *  an entry would only grow the stack, so the entry is replaced as before. */
  it('replaces the entry on desktop', () => {
    render(<SearchBar />);

    type('m');

    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith('/search', { replace: true });
  });

  it('does nothing on a blank query', () => {
    const onSubmit = jest.fn();
    render(<SearchBar isSmallScreen={true} onSubmit={onSubmit} />);

    type('   ');
    pressEnter();

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('does not navigate again when already on the results', () => {
    mockSearchState = { ...mockSearchState, query: 'mobile nav', debouncedQuery: 'mobile nav' };
    mockPathname = '/search';
    const onSubmit = jest.fn();
    render(<SearchBar isSmallScreen={true} onSubmit={onSubmit} />);

    pressEnter();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  /** Enter that confirms an IME candidate is not a submit — Safari reports it
   *  as keyCode 229 rather than through `isComposing`. */
  it('ignores the Enter that confirms an IME composition', () => {
    const onSubmit = jest.fn();
    render(<SearchBar isSmallScreen={true} onSubmit={onSubmit} />);

    type('にほん');
    fireEvent.keyDown(input(), { key: 'Enter', code: 'Enter', keyCode: 229 });
    fireEvent.keyDown(input(), { key: 'Enter', code: 'Enter', isComposing: true });

    expect(onSubmit).not.toHaveBeenCalled();
  });

  /** Below 16px iOS zooms the page into the focused field. */
  it('uses 16px text on touch and keeps the desktop size', () => {
    const { unmount } = render(<SearchBar isSmallScreen={true} />);
    expect(input()).toHaveClass('text-base', 'pr-9');
    unmount();

    render(<SearchBar />);
    expect(input()).toHaveClass('text-sm', 'pr-7');
  });

  it('commits the pending query before handing off, without waiting for the debounce', () => {
    const order: string[] = [];
    const onSubmit = jest.fn(() => order.push(`submit:${mockSearchState.debouncedQuery}`));
    render(<SearchBar isSmallScreen={true} onSubmit={onSubmit} />);

    type('mobile nav');
    pressEnter();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['submit:mobile nav']);
    expect(mockSearchState.isTyping).toBe(false);
  });

  it('lets go of the field so the on-screen keyboard closes', () => {
    render(<SearchBar isSmallScreen={true} onSubmit={jest.fn()} />);

    input().focus();
    type('mobile nav');
    pressEnter();

    expect(input()).not.toHaveFocus();
  });

  it('does nothing on an empty field', () => {
    const onSubmit = jest.fn();
    render(<SearchBar isSmallScreen={true} onSubmit={onSubmit} />);

    pressEnter();

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('labels the keyboard action as search only when it submits', () => {
    const { unmount } = render(<SearchBar isSmallScreen={true} onSubmit={jest.fn()} />);
    expect(input()).toHaveAttribute('enterkeyhint', 'search');
    unmount();

    render(<SearchBar />);
    expect(input()).not.toHaveAttribute('enterkeyhint');
  });

  it('keeps the desktop debounce untouched by Enter', () => {
    render(<SearchBar />);

    type('mobile nav');
    pressEnter();

    expect(mockSearchState.debouncedQuery).toBe('');
    settle();
    expect(mockSearchState.debouncedQuery).toBe('mobile nav');
  });

  describe('clearing on the results', () => {
    const clear = () => fireEvent.click(screen.getByLabelText('com_ui_clear_search'));

    beforeEach(() => {
      mockSearchState = { ...mockSearchState, query: 'mobile nav', debouncedQuery: 'mobile nav' };
      mockPathname = '/search';
    });

    /** Pushed from /c/abc: clearing goes back there, not to a new /c/new on top. */
    it('goes back on a phone when the field pushed /search', () => {
      mockLocationState = { searchPushed: true };
      render(<SearchBar isSmallScreen={true} onSubmit={jest.fn()} />);

      clear();

      expect(mockNavigate).toHaveBeenCalledWith(-1);
      expect(mockNewConversation).not.toHaveBeenCalled();
    });

    it('goes back on a phone when Backspace empties the field', () => {
      mockLocationState = { searchPushed: true };
      render(<SearchBar isSmallScreen={true} onSubmit={jest.fn()} />);

      type('');
      fireEvent.keyUp(input(), { key: 'Backspace' });

      expect(mockNavigate).toHaveBeenCalledWith(-1);
    });

    /** A reload or a link opened /search: there is no entry of ours behind it. */
    it('starts a new chat when /search was not pushed by the field', () => {
      render(<SearchBar isSmallScreen={true} onSubmit={jest.fn()} />);

      clear();

      expect(mockNavigate).toHaveBeenCalledWith('/c/new');
      expect(mockNewConversation).toHaveBeenCalledTimes(1);
    });

    it('keeps the desktop behavior: a new chat', () => {
      mockLocationState = { searchPushed: true };
      render(<SearchBar />);

      clear();

      expect(mockNavigate).toHaveBeenCalledWith('/c/new');
      expect(mockNavigate).not.toHaveBeenCalledWith(-1);
    });
  });
});
