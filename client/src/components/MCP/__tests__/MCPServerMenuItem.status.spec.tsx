import React from 'react';
import * as Ariakit from '@ariakit/react';
import { render, screen } from '@testing-library/react';
import type { MCPServerStatus } from 'librechat-data-provider';
import type { MCPServerDefinition } from '~/hooks/MCP/useMCPServerManager';
import MCPServerMenuItem from '../MCPServerMenuItem';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

const server = {
  serverName: 'grupo',
  config: { title: 'Grupo' },
} as unknown as MCPServerDefinition;
const idle: MCPServerStatus = {
  connectionState: 'disconnected',
  authorizationState: 'not_required',
  requiresOAuth: false,
};

function renderItem(serverStatus: MCPServerStatus, hasCustomUserVars: boolean) {
  return render(
    <Ariakit.MenuProvider defaultOpen>
      <Ariakit.Menu aria-label="servers">
        <MCPServerMenuItem
          server={server}
          isSelected={false}
          onToggle={jest.fn()}
          connectionStatus={{ grupo: serverStatus }}
          statusIconProps={{
            serverName: 'grupo',
            serverStatus,
            hasCustomUserVars,
            isInitializing: false,
            canCancel: false,
            onCancel: jest.fn(),
            onConfigClick: jest.fn(),
          }}
        />
      </Ariakit.Menu>
    </Ariakit.MenuProvider>,
  );
}

describe('MCPServerMenuItem connection status', () => {
  it('shows a server that needs nothing from the user as connecting on use, with no connect button', () => {
    renderItem(idle, false);

    expect(screen.getByRole('menuitemcheckbox')).toHaveAccessibleName(
      expect.stringContaining('com_nav_mcp_status_connects_on_use'),
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows a server that failed on use as an error with a retry button (#594)', () => {
    renderItem({ ...idle, connectionState: 'error', connectionFailure: 'connection' }, false);

    expect(screen.getByRole('menuitemcheckbox')).toHaveAccessibleName(
      expect.stringContaining('com_nav_mcp_status_error'),
    );
    expect(screen.getByRole('button')).toBeInTheDocument();
  });

  it('shows a server whose startup inspection failed as an error, not as ready', () => {
    renderItem({ ...idle, connectionState: 'error', connectionFailure: 'inspection' }, false);

    expect(screen.getByRole('menuitemcheckbox')).toHaveAccessibleName(
      expect.stringContaining('com_nav_mcp_status_error'),
    );
    expect(screen.getByRole('button')).toBeInTheDocument();
  });

  it('keeps the connect button when the user must sign in', () => {
    renderItem({ ...idle, requiresOAuth: true }, false);

    expect(screen.getByRole('menuitemcheckbox')).toHaveAccessibleName(
      expect.stringContaining('com_nav_mcp_status_needs_auth'),
    );
    expect(screen.getByRole('button')).toBeInTheDocument();
  });
});
