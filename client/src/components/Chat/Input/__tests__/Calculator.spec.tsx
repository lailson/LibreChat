import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import Calculator from '../Calculator';

const mockDebouncedChange = jest.fn();
let mockToggleState: boolean;
let mockIsPinned: boolean;
let mockCapabilities: string[] | undefined;

jest.mock('~/Providers', () => ({
  useBadgeRowContext: () => ({
    agentsConfig: mockCapabilities ? { capabilities: mockCapabilities } : undefined,
    calculator: {
      toggleState: mockToggleState,
      debouncedChange: mockDebouncedChange,
      isPinned: mockIsPinned,
    },
  }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('@librechat/client', () => ({
  CheckboxButton: ({
    checked,
    setValue,
    label,
  }: {
    checked: boolean;
    setValue: () => void;
    label: string;
  }) => (
    <button data-testid="calculator-toggle" data-checked={checked} onClick={setValue}>
      {label}
    </button>
  ),
}));

describe('Calculator composer toggle', () => {
  beforeEach(() => {
    mockToggleState = false;
    mockIsPinned = false;
    mockCapabilities = undefined;
    mockDebouncedChange.mockClear();
  });

  it('renders nothing when off and unpinned', () => {
    render(<Calculator />);
    expect(screen.queryByTestId('calculator-toggle')).toBeNull();
  });

  it('shows the active state when the chat has the calculator on', () => {
    mockToggleState = true;
    render(<Calculator />);
    const toggle = screen.getByTestId('calculator-toggle');
    expect(toggle).toHaveTextContent('com_ui_calculator');
    expect(toggle).toHaveAttribute('data-checked', 'true');
  });

  it('lets the user switch it off from the badge', () => {
    mockToggleState = true;
    render(<Calculator />);
    fireEvent.click(screen.getByTestId('calculator-toggle'));
    expect(mockDebouncedChange).toHaveBeenCalled();
  });

  it('stays visible, unchecked, when pinned', () => {
    mockIsPinned = true;
    render(<Calculator />);
    expect(screen.getByTestId('calculator-toggle')).toHaveAttribute('data-checked', 'false');
  });

  it("hides the badge when the agents endpoint lacks the 'tools' capability", () => {
    mockToggleState = true;
    mockIsPinned = true;
    mockCapabilities = ['memory', 'web_search'];
    render(<Calculator />);
    expect(screen.queryByTestId('calculator-toggle')).toBeNull();
  });

  it("shows the badge when the agents endpoint has the 'tools' capability", () => {
    mockToggleState = true;
    mockCapabilities = ['tools'];
    render(<Calculator />);
    expect(screen.getByTestId('calculator-toggle')).toBeInTheDocument();
  });
});
