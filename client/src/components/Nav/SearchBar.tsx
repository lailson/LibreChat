import React, { forwardRef, useState, useCallback, useMemo, useEffect, useRef } from 'react';
import debounce from 'lodash/debounce';
import { useRecoilState } from 'recoil';
import { Search, X } from 'lucide-react';
import { QueryKeys } from 'librechat-data-provider';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { useShortcutAriaKey } from '~/hooks/useKeyboardShortcuts';
import { useLocalize, useNewConvo } from '~/hooks';
import { cn, isImeEnter } from '~/utils';
import store from '~/store';

/** History-entry state marking a `/search` this field pushed (see `clearSearch`). */
const PUSHED_RESULTS = 'searchPushed';

const isPushedResults = (state: unknown): boolean =>
  typeof state === 'object' &&
  state !== null &&
  PUSHED_RESULTS in state &&
  state[PUSHED_RESULTS] === true;

type SearchBarProps = {
  isSmallScreen?: boolean;
  /**
   * Called on Enter with a query that is not blank, after the pending debounce is
   * committed and the route is `/search`, so the results are already loading.
   * The drawer passes this to get out of the way of them; without it Enter does
   * nothing, as before.
   */
  onSubmit?: () => void;
};

const SearchBar = forwardRef((props: SearchBarProps, ref: React.Ref<HTMLDivElement>) => {
  const localize = useLocalize();
  const location = useLocation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { isSmallScreen, onSubmit } = props;

  const { newConversation: newConvo } = useNewConvo();
  const [search, setSearchState] = useRecoilState(store.search);

  /**
   * Seeded from the stored query rather than blank. The field is mounted in
   * two places — the list on a pointer device, the drawer's bottom bar on
   * touch — so crossing the breakpoint mid-search destroys one instance and
   * builds another. Starting empty would leave the results still filtered by a
   * query the box no longer shows, with no clear affordance to undo it.
   */
  const [text, setText] = useState(() => search.query ?? '');
  const inputRef = useRef<HTMLInputElement>(null);
  const [showClearIcon, setShowClearIcon] = useState(() => (search.query ?? '').length > 0);
  const focusSearchAriaKey = useShortcutAriaKey('focusSearch');

  const clearSearch = useCallback(
    (pathname?: string) => {
      /** On a phone, back is how the results are left, so clearing a search
       *  that pushed `/search` returns to the chat it started from instead of
       *  stacking a fresh `/c/new` on top. Opened any other way (a reload, a
       *  link), there is nothing of ours to go back to. */
      if (isSmallScreen === true && pathname === '/search' && isPushedResults(location.state)) {
        navigate(-1);
        return;
      }
      if (pathname?.includes('/search') || pathname === '/c/new') {
        queryClient.removeQueries([QueryKeys.messages]);
        newConvo({ disableFocus: true });
        navigate('/c/new');
      }
    },
    [isSmallScreen, location.state, newConvo, navigate, queryClient],
  );

  const sendRequest = useCallback(
    (value: string) => {
      if (!value) {
        return;
      }
      queryClient.invalidateQueries([QueryKeys.messages]);
    },
    [queryClient],
  );

  const commitQuery = useRef<(value: string) => void>(() => undefined);
  commitQuery.current = (value: string) => {
    setSearchState((prev) => ({ ...prev, debouncedQuery: value, isTyping: false }));
    sendRequest(value);
  };

  /**
   * One instance for the lifetime of the field, reading the current handlers
   * through the ref, so `cancel` always reaches the timer that is actually
   * pending. Rebuilding the debounce whenever its dependencies changed would
   * leave the previous instance's timer running past the cancel meant to stop
   * it, and cancelling on that rebuild would instead discard live keystrokes.
   */
  const debouncedSetDebouncedQuery = useMemo(
    () => debounce((value: string) => commitQuery.current(value), 500),
    [],
  );

  /**
   * The commit writes to shared state, so a timer left running outlives the
   * field that scheduled it. This one publishes instead of discarding, because
   * the field can leave with work pending and no successor to inherit it: the
   * bottom bar drops the search entirely when you switch panels, and abandoning
   * the commit there would strand `isTyping` with results the box no longer
   * matches. Flushing is synchronous with the unmount, so it lands before any
   * edit a replacement field might make and cannot overwrite one.
   */
  useEffect(() => () => debouncedSetDebouncedQuery.flush(), [debouncedSetDebouncedQuery]);

  const clearText = useCallback(
    (pathname?: string) => {
      debouncedSetDebouncedQuery.cancel();
      setShowClearIcon(false);
      setText('');
      setSearchState((prev) => ({
        ...prev,
        query: '',
        debouncedQuery: '',
        isTyping: false,
      }));
      clearSearch(pathname);
      inputRef.current?.focus();
    },
    [setSearchState, clearSearch, debouncedSetDebouncedQuery],
  );

  const handleKeyUp = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      const { value } = e.target as HTMLInputElement;
      if (e.key === 'Backspace' && value === '') {
        clearText(location.pathname);
      }
    },
    [clearText, location.pathname],
  );

  /**
   * Results live on `/search`. On a phone entering it is a push: back is the
   * main way out of the results, and it has to land on the conversation the
   * search started from (`clearSearch` uses the mark to go back). On desktop
   * the rail stays on screen, so it replaces the entry as before rather than
   * growing the stack on every search and clear. Already there, nothing to do.
   */
  const routeToResults = useCallback(() => {
    if (location.pathname === '/search') {
      return;
    }
    if (isSmallScreen === true) {
      navigate('/search', { state: { [PUSHED_RESULTS]: true } });
      return;
    }
    navigate('/search', { replace: true });
  }, [isSmallScreen, location.pathname, navigate]);

  const onChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setShowClearIcon(value.length > 0);
    setText(value);
    setSearchState((prev) => ({
      ...prev,
      query: value,
      isTyping: true,
    }));
    debouncedSetDebouncedQuery(value);
    if (value.length > 0) {
      routeToResults();
    }
  };

  // Automatically set isTyping to false when loading is done and debouncedQuery matches query
  // (prevents stuck loading state if input is still focused)
  useEffect(() => {
    if (search.isTyping && !search.isSearching && search.debouncedQuery === search.query) {
      setSearchState((prev) => ({ ...prev, isTyping: false }));
    }
  }, [search.isTyping, search.isSearching, search.debouncedQuery, search.query, setSearchState]);

  return (
    <div
      ref={ref}
      className="group relative flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg border-2 border-transparent px-3 py-1.5 text-text-primary focus-within:border-ring-primary focus-within:bg-surface-active-alt hover:bg-surface-active-alt"
    >
      <Search
        aria-hidden="true"
        className="absolute left-3 h-4 w-4 text-text-secondary group-focus-within:text-text-primary group-hover:text-text-primary"
      />
      <input
        type="text"
        data-testid="nav-search-input"
        ref={inputRef}
        className={cn(
          'm-0 mr-0 w-full border-none bg-transparent p-0 pl-7 leading-tight placeholder-text-secondary placeholder-opacity-100 focus-visible:outline-none group-focus-within:placeholder-text-primary group-hover:placeholder-text-primary',
          /** Right padding clears the clear button: its offset plus its 20px
           *  (`w-5`) — `right-[7px]` → 27px (`pr-7`), `right-[16px]` → 36px
           *  (`pr-9`). 16px text on touch: iOS zooms into any smaller field. */
          isSmallScreen === true ? 'pr-9 text-base' : 'pr-7 text-sm',
        )}
        value={text}
        onChange={onChange}
        onKeyDown={(e) => {
          e.code === 'Space' ? e.stopPropagation() : null;
          if (
            onSubmit &&
            e.key === 'Enter' &&
            !isImeEnter(e) &&
            e.currentTarget.value.trim().length > 0
          ) {
            e.preventDefault();
            debouncedSetDebouncedQuery.flush();
            /** A query inherited from the store (the field reopened mid-search)
             *  submits without a keystroke, so `onChange` never routed it. */
            routeToResults();
            e.currentTarget.blur();
            onSubmit();
          }
        }}
        enterKeyHint={onSubmit ? 'search' : undefined}
        aria-label={localize('com_nav_search_placeholder')}
        aria-keyshortcuts={focusSearchAriaKey}
        placeholder={localize('com_nav_search_placeholder')}
        onKeyUp={handleKeyUp}
        onFocus={() => setSearchState((prev) => ({ ...prev, isSearching: true }))}
        onBlur={() => setSearchState((prev) => ({ ...prev, isSearching: false }))}
        autoComplete="off"
        dir="auto"
      />
      <button
        type="button"
        aria-label={localize('com_ui_clear_search')}
        className={cn(
          'absolute right-[7px] flex h-5 w-5 items-center justify-center rounded-full border-none bg-transparent p-0 transition-opacity duration-200',
          showClearIcon ? 'opacity-100' : 'opacity-0',
          isSmallScreen === true ? 'right-[16px]' : '',
        )}
        onClick={() => clearText(location.pathname)}
        tabIndex={showClearIcon ? 0 : -1}
        disabled={!showClearIcon}
      >
        <X className="h-5 w-5 cursor-pointer" aria-hidden="true" />
      </button>
    </div>
  );
});

export default SearchBar;
