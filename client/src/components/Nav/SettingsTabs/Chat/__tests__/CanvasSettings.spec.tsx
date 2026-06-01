import { render, screen, fireEvent } from '@testing-library/react';
import { ArtifactModes } from 'librechat-data-provider';
import { RecoilRoot, useRecoilValue } from 'recoil';
import { CanvasSettings } from '../CanvasSettings';
import store from '~/store';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('@librechat/client', () => ({
  ESide: { Bottom: 'bottom' },
  InfoHoverCard: () => <span data-testid="info" />,
  Dropdown: ({
    value,
    onChange,
    options,
  }: {
    value: string;
    onChange: (v: string) => void;
    options: Array<{ value: string; label: string }>;
  }) => (
    <select
      data-testid="canvas-mode-dropdown"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  ),
}));

function ModeProbe() {
  const mode = useRecoilValue(store.artifactsMode);
  return <span data-testid="mode-probe">{mode}</span>;
}

const renderSettings = () =>
  render(
    <RecoilRoot>
      <CanvasSettings />
      <ModeProbe />
    </RecoilRoot>,
  );

describe('CanvasSettings', () => {
  it('renders the Canvas mode options', () => {
    renderSettings();
    const dropdown = screen.getByTestId('canvas-mode-dropdown') as HTMLSelectElement;
    expect(dropdown).toBeInTheDocument();
    expect(screen.getByText('com_ui_canvas_mode_standard')).toBeInTheDocument();
    expect(screen.getByText('com_ui_canvas_mode_uikit')).toBeInTheDocument();
  });

  it('persists the selected mode to the recoil atom', () => {
    renderSettings();
    fireEvent.change(screen.getByTestId('canvas-mode-dropdown'), {
      target: { value: ArtifactModes.SHADCNUI },
    });
    expect(screen.getByTestId('mode-probe')).toHaveTextContent(ArtifactModes.SHADCNUI);
  });
});
