import React from 'react';
import * as Ariakit from '@ariakit/react';
import userEvent from '@testing-library/user-event';
import { render, screen } from '@testing-library/react';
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

describe('MCPServerMenuItem', () => {
  it('shows the full name and the description on hover', async () => {
    const user = userEvent.setup();
    renderItem(
      server({
        title: 'Pesquisa de jurisprudência dos tribunais superiores',
        description: 'Busca acórdãos do STF e do STJ por tema.',
      }),
    );

    await user.hover(screen.getByRole('menuitemcheckbox'));

    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Pesquisa de jurisprudência dos tribunais superiores — Busca acórdãos do STF e do STJ por tema.',
    );
  });

  it('shows the full name alone when the server has no description', async () => {
    const user = userEvent.setup();
    renderItem(server({ title: 'Diário Oficial' }));

    await user.hover(screen.getByRole('menuitemcheckbox'));

    expect(await screen.findByRole('tooltip')).toHaveTextContent(/^Diário Oficial$/);
  });

  it('lets the name and the description wrap to two lines instead of one truncated line', () => {
    renderItem(server({ title: 'Diário Oficial', description: 'Publicações do dia.' }));

    expect(screen.getByText('Diário Oficial')).toHaveClass('line-clamp-2');
    expect(screen.getByText('Publicações do dia.')).toHaveClass('line-clamp-2');
  });
});
