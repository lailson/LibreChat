import React from 'react';
import * as Ariakit from '@ariakit/react';
import { act, render, screen, fireEvent } from '@testing-library/react';
import type { MCPServerDefinition } from '~/hooks/MCP/useMCPServerManager';
import MCPServerMenuItem from '../MCPServerMenuItem';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

const server = (config: Record<string, unknown>) =>
  ({ serverName: 'jurisprudencia', config }) as unknown as MCPServerDefinition;

function renderItem(definition: MCPServerDefinition) {
  return render(
    <Ariakit.MenuProvider defaultOpen>
      <Ariakit.Menu aria-label="servers">
        <MCPServerMenuItem server={definition} isSelected={false} onToggle={jest.fn()} />
      </Ariakit.Menu>
    </Ariakit.MenuProvider>,
  );
}

/** Ariakit opens a tooltip after its `showTimeout` (500 ms); the clock is driven instead of waited on. */
const TOOLTIP_SHOW_TIMEOUT_MS = 500;

/** Ariakit only counts the pointer as moving when consecutive events differ in screen coordinates;
 *  its NODE_ENV=test shortcut is off under `test:ci`, which runs with NODE_ENV=development, and
 *  user-event's hover moves at (0, 0). So the hover travels between two real points. */
function hoverUntilTooltip(element: HTMLElement) {
  fireEvent.mouseEnter(element);
  fireEvent.mouseMove(element, { screenX: 10, screenY: 10 });
  fireEvent.mouseMove(element, { screenX: 20, screenY: 20 });
  act(() => {
    jest.advanceTimersByTime(TOOLTIP_SHOW_TIMEOUT_MS);
  });
  return screen.getByRole('tooltip');
}

describe('MCPServerMenuItem', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('shows the full name and the description on hover', () => {
    renderItem(
      server({
        title: 'Pesquisa de jurisprudência dos tribunais superiores',
        description: 'Busca acórdãos do STF e do STJ por tema.',
      }),
    );

    const tooltip = hoverUntilTooltip(screen.getByRole('menuitemcheckbox'));

    expect(tooltip).toHaveTextContent(
      'Pesquisa de jurisprudência dos tribunais superiores — Busca acórdãos do STF e do STJ por tema.',
    );
  });

  it('shows the full name alone when the server has no description', () => {
    renderItem(server({ title: 'Diário Oficial' }));

    const tooltip = hoverUntilTooltip(screen.getByRole('menuitemcheckbox'));

    expect(tooltip).toHaveTextContent(/^Diário Oficial$/);
  });

  it('lets the name and the description wrap to two lines instead of one truncated line', () => {
    renderItem(server({ title: 'Diário Oficial', description: 'Publicações do dia.' }));

    expect(screen.getByText('Diário Oficial')).toHaveClass('line-clamp-2');
    expect(screen.getByText('Publicações do dia.')).toHaveClass('line-clamp-2');
  });
});
