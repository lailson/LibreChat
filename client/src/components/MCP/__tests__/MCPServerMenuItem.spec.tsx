import React from 'react';
import * as Ariakit from '@ariakit/react';
import userEvent from '@testing-library/user-event';
import { act, render, screen } from '@testing-library/react';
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

/** Ariakit opens a tooltip after its `showTimeout` (500 ms). On a loaded CI runner, hover plus that
 *  delay outran `findByRole`'s one-second wait, so the clock is driven instead of waited on. */
const TOOLTIP_SHOW_TIMEOUT_MS = 500;

async function hoverUntilTooltip(element: HTMLElement) {
  const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
  await user.hover(element);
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

  it('shows the full name and the description on hover', async () => {
    renderItem(
      server({
        title: 'Pesquisa de jurisprudência dos tribunais superiores',
        description: 'Busca acórdãos do STF e do STJ por tema.',
      }),
    );

    const tooltip = await hoverUntilTooltip(screen.getByRole('menuitemcheckbox'));

    expect(tooltip).toHaveTextContent(
      'Pesquisa de jurisprudência dos tribunais superiores — Busca acórdãos do STF e do STJ por tema.',
    );
  });

  it('shows the full name alone when the server has no description', async () => {
    renderItem(server({ title: 'Diário Oficial' }));

    const tooltip = await hoverUntilTooltip(screen.getByRole('menuitemcheckbox'));

    expect(tooltip).toHaveTextContent(/^Diário Oficial$/);
  });

  it('lets the name and the description wrap to two lines instead of one truncated line', () => {
    renderItem(server({ title: 'Diário Oficial', description: 'Publicações do dia.' }));

    expect(screen.getByText('Diário Oficial')).toHaveClass('line-clamp-2');
    expect(screen.getByText('Publicações do dia.')).toHaveClass('line-clamp-2');
  });
});
