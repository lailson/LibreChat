import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { RecoilRoot } from 'recoil';
import { ForkSettings } from '../ForkSettings';

jest.mock('~/hooks', () => ({
  __esModule: true,
  useLocalize: () => (key: string) => key,
}));

jest.mock('@librechat/client', () => ({
  __esModule: true,
  Dropdown: ({
    testId,
    options,
  }: {
    testId?: string;
    options: Array<{ value: string; label: string }>;
  }) => (
    <div data-testid={testId}>
      {options.map((o) => (
        <span key={o.value}>{o.label}</span>
      ))}
    </div>
  ),
  Switch: ({ 'data-testid': testId }: { 'data-testid'?: string }) => (
    <input type="checkbox" data-testid={testId} />
  ),
  InfoHoverCard: () => null,
  ESide: { Bottom: 'bottom' },
}));

const renderSettings = () =>
  render(
    <RecoilRoot>
      <ForkSettings />
    </RecoilRoot>,
  );

describe('ForkSettings (relocated fork modes)', () => {
  it('always shows the default-fork-option dropdown with all three modes', () => {
    renderSettings();
    expect(screen.getByTestId('fork-setting-dropdown')).toBeInTheDocument();
    expect(screen.getByText('com_ui_fork_visible')).toBeInTheDocument();
    expect(screen.getByText('com_ui_fork_branches')).toBeInTheDocument();
    expect(screen.getByText('com_ui_fork_all_target')).toBeInTheDocument();
  });

  it('shows the split-at-target toggle', () => {
    renderSettings();
    expect(screen.getByTestId('splitAtTarget')).toBeInTheDocument();
  });

  it('no longer renders the "remember default fork" gate', () => {
    renderSettings();
    expect(screen.queryByTestId('rememberDefaultFork')).not.toBeInTheDocument();
  });
});
