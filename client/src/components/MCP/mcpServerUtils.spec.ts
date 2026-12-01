import type { MCPServerStatus } from 'librechat-data-provider';
import {
  connectsOnUse,
  getStatusColor,
  getStatusTextKey,
  serverNeedsAction,
  shouldShowActionButton,
  isMCPServerReadyForAgent,
} from './mcpServerUtils';

const status = (
  connectionState: MCPServerStatus['connectionState'],
  authorizationState: MCPServerStatus['authorizationState'],
): MCPServerStatus => ({ connectionState, authorizationState, requiresOAuth: false });

describe('isMCPServerReadyForAgent', () => {
  it('treats an authorized idle request-scoped server as ready', () => {
    expect(isMCPServerReadyForAgent(status('disconnected', 'authorized'), true)).toBe(true);
  });

  it('treats an idle request-scoped server without an auth requirement as ready', () => {
    expect(isMCPServerReadyForAgent(status('disconnected', 'not_required'), true)).toBe(true);
  });

  it('keeps request-scoped servers gated while authorization is incomplete or failed', () => {
    expect(isMCPServerReadyForAgent(status('disconnected', 'needs_authorization'), true)).toBe(
      false,
    );
    expect(isMCPServerReadyForAgent(status('error', 'error'), true)).toBe(false);
  });

  it('requires declared custom variables before an on-demand server is ready', () => {
    const missingConfiguration = {
      ...status('disconnected', 'not_required'),
      configurationState: 'needs_configuration' as const,
    };
    const configured = {
      ...missingConfiguration,
      configurationState: 'configured' as const,
    };

    expect(isMCPServerReadyForAgent(missingConfiguration, true, true)).toBe(false);
    expect(isMCPServerReadyForAgent(configured, true, true)).toBe(true);
  });

  it('requires a live connection for servers that are not request-scoped', () => {
    expect(isMCPServerReadyForAgent(status('disconnected', 'not_required'), false)).toBe(false);
    expect(isMCPServerReadyForAgent(status('connected', 'not_required'), false)).toBe(true);
  });
});

describe('shouldShowActionButton', () => {
  it('keeps configuration actionable for an idle request-scoped server', () => {
    const serverStatus: MCPServerStatus = {
      connectionState: 'disconnected',
      authorizationState: 'not_required',
      requiresOAuth: false,
      requestScoped: true,
      configurationState: 'needs_configuration',
    };
    const baseProps = {
      serverName: 'server',
      serverStatus,
      isInitializing: false,
      canCancel: false,
      onCancel: jest.fn(),
      onConfigClick: jest.fn(),
    };

    expect(shouldShowActionButton({ ...baseProps, hasCustomUserVars: true })).toBe(true);
    expect(shouldShowActionButton({ ...baseProps, hasCustomUserVars: false })).toBe(false);
  });
});

describe('a server that connects on its own when used', () => {
  /** A group server whose credential is the admin's, in the server config: no OAuth, no user vars. */
  const idle: MCPServerStatus = {
    connectionState: 'disconnected',
    authorizationState: 'not_required',
    requiresOAuth: false,
  };
  const props = (serverStatus: MCPServerStatus, hasCustomUserVars: boolean) => ({
    serverName: 'grupo',
    serverStatus,
    hasCustomUserVars,
    isInitializing: false,
    canCancel: false,
    onCancel: jest.fn(),
    onConfigClick: jest.fn(),
  });

  it('is recognised only when nothing is asked of the user', () => {
    expect(connectsOnUse(idle, false)).toBe(true);
    expect(connectsOnUse(idle, true)).toBe(false);
    expect(connectsOnUse(idle, undefined)).toBe(false);
    expect(connectsOnUse({ ...idle, requiresOAuth: true }, false)).toBe(false);
    expect(connectsOnUse({ ...idle, requestScoped: true }, false)).toBe(false);
    expect(connectsOnUse({ ...idle, connectionState: 'error' }, false)).toBe(false);
    expect(connectsOnUse({ ...idle, connectionState: 'connected' }, false)).toBe(false);
    expect(connectsOnUse(undefined, false)).toBe(false);
  });

  it('reads as ready, not as off', () => {
    const map = { grupo: idle };
    expect(getStatusColor('grupo', map, undefined, false)).toBe('bg-status-info');
    expect(getStatusTextKey('grupo', map, undefined, false)).toBe(
      'com_nav_mcp_status_connects_on_use',
    );
  });

  it('keeps the old reading when the caller does not know about user variables', () => {
    const map = { grupo: idle };
    expect(getStatusColor('grupo', map)).toBe('bg-status-neutral');
    expect(getStatusTextKey('grupo', map)).toBe('com_nav_mcp_status_disconnected');
  });

  it('offers no connect button, which would suggest it must be switched on', () => {
    expect(shouldShowActionButton(props(idle, false))).toBe(false);
  });

  it('still asks for action when the user has something to do', () => {
    expect(shouldShowActionButton(props(idle, true))).toBe(true);
    expect(shouldShowActionButton(props({ ...idle, requiresOAuth: true }, false))).toBe(true);
    expect(shouldShowActionButton(props({ ...idle, connectionState: 'error' }, false))).toBe(true);
  });
});

describe('a server whose last inspection or connection failed (#594)', () => {
  const idle: MCPServerStatus = {
    connectionState: 'disconnected',
    authorizationState: 'not_required',
    requiresOAuth: false,
  };
  const props = (serverStatus: MCPServerStatus) => ({
    serverName: 'grupo',
    serverStatus,
    hasCustomUserVars: false,
    isInitializing: false,
    canCancel: false,
    onCancel: jest.fn(),
    onConfigClick: jest.fn(),
  });

  it.each(['connection', 'inspection'] as const)(
    'reads a %s failure as an error with a retry button, not as ready',
    (connectionFailure) => {
      /** The wire shape: the status endpoint reports a recorded failure as `error`. */
      const failed: MCPServerStatus = { ...idle, connectionState: 'error', connectionFailure };
      const map = { grupo: failed };

      expect(connectsOnUse(failed, false)).toBe(false);
      expect(getStatusColor('grupo', map, undefined, false)).toBe('bg-status-error');
      expect(getStatusTextKey('grupo', map, undefined, false)).toBe('com_nav_mcp_status_error');
      expect(serverNeedsAction(failed, false)).toBe(true);
      expect(shouldShowActionButton(props(failed))).toBe(true);
    },
  );

  it('still reads as an error when the caller does not know about user variables', () => {
    const map = {
      grupo: {
        ...idle,
        connectionState: 'error' as const,
        connectionFailure: 'connection' as const,
      },
    };
    expect(getStatusColor('grupo', map)).toBe('bg-status-error');
    expect(getStatusTextKey('grupo', map)).toBe('com_nav_mcp_status_error');
  });
});
