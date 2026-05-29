import React from 'react';
import { RecoilRoot, useRecoilValue } from 'recoil';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import TogglePanel from '../TogglePanel';
import store from '~/store';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${values[0]}` : key,
}));

jest.mock('@librechat/client', () => ({
  TooltipAnchor: ({ render: renderProp }: { render: React.ReactNode }) => renderProp,
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}));

function OpenStateProbe() {
  const open = useRecoilValue(store.sidePanelOpen);
  return <span data-testid="open-state">{String(open)}</span>;
}

const renderToggle = () =>
  render(
    <RecoilRoot>
      <TogglePanel />
      <OpenStateProbe />
    </RecoilRoot>,
  );

describe('TogglePanel', () => {
  it('starts closed and exposes an open affordance', () => {
    renderToggle();
    const button = screen.getByTestId('toggle-panel-button');

    expect(screen.getByTestId('open-state')).toHaveTextContent('false');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveAttribute('aria-label', 'com_ui_open_var:com_nav_control_panel');
    expect(button).toHaveAttribute('aria-controls', 'controls-nav');
  });

  it('toggles the panel open and closed on click', () => {
    renderToggle();
    const button = screen.getByTestId('toggle-panel-button');

    fireEvent.click(button);
    expect(screen.getByTestId('open-state')).toHaveTextContent('true');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(button).toHaveAttribute('aria-label', 'com_ui_close_var:com_nav_control_panel');

    fireEvent.click(button);
    expect(screen.getByTestId('open-state')).toHaveTextContent('false');
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });
});
