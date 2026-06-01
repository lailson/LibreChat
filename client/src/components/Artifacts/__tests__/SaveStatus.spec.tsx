import { render, screen, act } from '@testing-library/react';
import SaveStatus from '../SaveStatus';

let mockMutationState: {
  isMutating: boolean;
  justSaved: boolean;
  setJustSaved: jest.Mock;
};

jest.mock('~/Providers', () => ({
  useMutationState: () => mockMutationState,
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

describe('SaveStatus', () => {
  beforeEach(() => {
    mockMutationState = { isMutating: false, justSaved: false, setJustSaved: jest.fn() };
  });

  it('renders nothing when idle', () => {
    const { container } = render(<SaveStatus />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the saving indicator while mutating', () => {
    mockMutationState.isMutating = true;
    render(<SaveStatus />);
    expect(screen.getByText('com_ui_saving')).toBeInTheDocument();
  });

  it('shows the saved indicator after a successful save', () => {
    mockMutationState.justSaved = true;
    render(<SaveStatus />);
    expect(screen.getByText('com_ui_saved')).toBeInTheDocument();
  });

  it('clears the saved indicator after the timeout elapses', () => {
    jest.useFakeTimers();
    mockMutationState.justSaved = true;
    render(<SaveStatus />);
    act(() => {
      jest.advanceTimersByTime(2000);
    });
    expect(mockMutationState.setJustSaved).toHaveBeenCalledWith(false);
    jest.useRealTimers();
  });
});
