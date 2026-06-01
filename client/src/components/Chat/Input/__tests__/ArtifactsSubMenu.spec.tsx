import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ArtifactsSubMenu from '../ArtifactsSubMenu';

jest.mock('@ariakit/react', () => ({
  MenuItem: ({
    children,
    onClick,
    ...props
  }: React.PropsWithChildren<{ onClick?: (e: React.MouseEvent) => void }>) => (
    <div data-testid="artifacts-menuitem" onClick={onClick} {...props}>
      {children}
    </div>
  ),
}));

jest.mock('@librechat/client', () => ({
  PinIcon: () => <svg data-testid="pin-icon" />,
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

const setup = (overrides = {}) => {
  const handleArtifactsToggle = jest.fn();
  const setIsArtifactsPinned = jest.fn();
  render(
    <ArtifactsSubMenu
      isArtifactsPinned={false}
      setIsArtifactsPinned={setIsArtifactsPinned}
      handleArtifactsToggle={handleArtifactsToggle}
      {...overrides}
    />,
  );
  return { handleArtifactsToggle, setIsArtifactsPinned };
};

describe('ArtifactsSubMenu', () => {
  it('renders the Canvas label and pin control', () => {
    setup();
    expect(screen.getByText('com_ui_artifacts')).toBeInTheDocument();
    expect(screen.getByTestId('pin-icon')).toBeInTheDocument();
  });

  it('does not render the removed mode submenu options', () => {
    setup();
    expect(screen.queryByText('com_ui_artifacts_options')).toBeNull();
    expect(screen.queryByText('com_ui_include_shadcnui')).toBeNull();
    expect(screen.queryByText('com_ui_custom_prompt_mode')).toBeNull();
  });

  it('toggles artifacts when the row is clicked', () => {
    const { handleArtifactsToggle } = setup();
    fireEvent.click(screen.getByTestId('artifacts-menuitem'));
    expect(handleArtifactsToggle).toHaveBeenCalledTimes(1);
  });

  it('pins without toggling artifacts', () => {
    const { handleArtifactsToggle, setIsArtifactsPinned } = setup();
    fireEvent.click(screen.getByLabelText('Pin'));
    expect(setIsArtifactsPinned).toHaveBeenCalledWith(true);
    expect(handleArtifactsToggle).not.toHaveBeenCalled();
  });
});
