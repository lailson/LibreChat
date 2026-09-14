import React from 'react';
import { RecoilRoot } from 'recoil';
import { render, screen, fireEvent } from '@testing-library/react';
import { ArtifactModes } from 'librechat-data-provider';
import Artifacts from '../Artifacts';
import store from '~/store';

const mockDebouncedChange = jest.fn();
let mockToggleState: string;
let mockIsPinned: boolean;

jest.mock('~/Providers', () => ({
  useBadgeRowContext: () => ({
    artifacts: {
      toggleState: mockToggleState,
      debouncedChange: mockDebouncedChange,
      isPinned: mockIsPinned,
    },
  }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  // 0.8.7: o componente passou a consultar capacidades de agente; o mock
  // devolve tudo habilitado — o spec testa o toggle, não as capacidades.
  useAgentCapabilities: () => ({ artifactsEnabled: true }),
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
    <button data-testid="artifacts-toggle" data-checked={checked} onClick={setValue}>
      {label}
    </button>
  ),
}));

const renderArtifacts = (mode: string = ArtifactModes.DEFAULT) =>
  render(
    <RecoilRoot initializeState={({ set }) => set(store.artifactsMode, mode)}>
      <Artifacts />
    </RecoilRoot>,
  );

describe('Artifacts composer toggle', () => {
  beforeEach(() => {
    mockToggleState = '';
    mockIsPinned = false;
    mockDebouncedChange.mockClear();
  });

  it('renders nothing when disabled and unpinned', () => {
    renderArtifacts();
    expect(screen.queryByTestId('artifacts-toggle')).toBeNull();
  });

  it('renders when pinned even if disabled', () => {
    mockIsPinned = true;
    renderArtifacts();
    expect(screen.getByTestId('artifacts-toggle')).toBeInTheDocument();
    expect(screen.getByTestId('artifacts-toggle')).toHaveAttribute('data-checked', 'false');
  });

  it('enables using the global Canvas mode preference', () => {
    mockIsPinned = true;
    renderArtifacts(ArtifactModes.SHADCNUI);
    fireEvent.click(screen.getByTestId('artifacts-toggle'));
    expect(mockDebouncedChange).toHaveBeenCalledWith({ value: ArtifactModes.SHADCNUI });
  });

  it('disables by clearing the value', () => {
    mockToggleState = ArtifactModes.DEFAULT;
    renderArtifacts();
    expect(screen.getByTestId('artifacts-toggle')).toHaveAttribute('data-checked', 'true');
    fireEvent.click(screen.getByTestId('artifacts-toggle'));
    expect(mockDebouncedChange).toHaveBeenCalledWith({ value: '' });
  });

  it('does not render a mode submenu trigger', () => {
    mockToggleState = ArtifactModes.DEFAULT;
    renderArtifacts();
    expect(screen.queryByText('com_ui_artifacts_options')).toBeNull();
    expect(screen.queryByText('com_ui_include_shadcnui')).toBeNull();
    expect(screen.queryByText('com_ui_custom_prompt_mode')).toBeNull();
  });
});
