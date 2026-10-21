import { render } from '@testing-library/react';
import FileSearch from '../FileSearch';

let mockToggleState: boolean;
let mockStartupConfig: { interface: Record<string, unknown> } | undefined;
const mockSetToggleState = jest.fn();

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
    mockToggleState = true;
    mockStartupConfig = { interface: {} };
  });

  /** Stored on before the flag closed chat search, it would stay on but hidden. */
  it('clears a stored toggle once interface.chatFileSearch is false', () => {
    mockStartupConfig = { interface: { chatFileSearch: false } };
    render(<FileSearch />);
    expect(mockSetToggleState).toHaveBeenCalledWith(false);
  });

  it('keeps the toggle while the startup config is still loading', () => {
    mockStartupConfig = undefined;
    render(<FileSearch />);
    expect(mockSetToggleState).not.toHaveBeenCalled();
  });

  it('keeps the toggle when chat file search is on', () => {
    render(<FileSearch />);
    expect(mockSetToggleState).not.toHaveBeenCalled();
  });
});
