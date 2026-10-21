import { render } from '@testing-library/react';
import FileSearch from '../FileSearch';

let mockToggleState: boolean;
let mockStartupConfig: { interface: Record<string, unknown> } | undefined;
const mockSetToggleState = jest.fn();
const mockSetEphemeralAgent = jest.fn();

jest.mock('@librechat/client', () => ({
  CheckboxButton: () => null,
  VectorIcon: () => null,
}));

jest.mock('~/Providers', () => ({
  useBadgeRowContext: () => ({
    fileSearch: {
      toggleState: mockToggleState,
      debouncedChange: jest.fn(),
      setToggleState: mockSetToggleState,
      setEphemeralAgent: mockSetEphemeralAgent,
      isPinned: false,
    },
  }),
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: mockStartupConfig }),
}));

jest.mock('~/hooks/Roles/useHasAccess', () => ({ __esModule: true, default: () => true }));

/* The real chat file search hooks, reading the mocked startup config. */
jest.mock('~/hooks', () => {
  const actual = jest.requireActual('~/hooks/Files/useChatFileSearchAccess');
  return {
    useLocalize: () => (key: string) => key,
    useChatFileSearchAccess: () => actual.default(),
    useChatFileSearchTurnedOff: () => actual.useChatFileSearchTurnedOff(),
  };
});

describe('FileSearch', () => {
  beforeEach(() => {
    mockSetToggleState.mockClear();
    mockSetEphemeralAgent.mockClear();
    mockToggleState = true;
    mockStartupConfig = { interface: {} };
  });

  /** Stored on before the flag closed chat search, it would stay on but hidden. */
  /** Only this conversation's state: the toggle's own setter would also write the
   *  user's default for new chats. */
  it('clears a stored toggle once interface.chatFileSearch is false, in the conversation only', () => {
    mockStartupConfig = { interface: { chatFileSearch: false } };
    render(<FileSearch />);

    expect(mockSetToggleState).not.toHaveBeenCalled();
    expect(mockSetEphemeralAgent).toHaveBeenCalledTimes(1);
    const updater = mockSetEphemeralAgent.mock.calls[0][0];
    expect(updater({ web_search: true, file_search: true })).toEqual({
      web_search: true,
      file_search: false,
    });
  });

  it('keeps the toggle while the startup config is still loading', () => {
    mockStartupConfig = undefined;
    render(<FileSearch />);
    expect(mockSetEphemeralAgent).not.toHaveBeenCalled();
  });

  it('keeps the toggle when chat file search is on', () => {
    render(<FileSearch />);
    expect(mockSetEphemeralAgent).not.toHaveBeenCalled();
  });
});
