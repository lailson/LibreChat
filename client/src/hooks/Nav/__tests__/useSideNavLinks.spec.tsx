import { renderHook } from '@testing-library/react';
import { EModelEndpoint, Permissions, PermissionTypes, SystemRoles } from 'librechat-data-provider';
import useSideNavLinks from '../useSideNavLinks';

/**
 * TASK-144/145: "Configurações MCP" and "Parâmetros" are admin-only side nav
 * entries. Common users reaching the MCP panel from the menu hit /api/mcp/tools
 * OAuth failures, so role grants alone (USE/CREATE) must not surface them.
 */
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: jest.fn(),
}));

jest.mock('~/hooks/Roles/useHasAccess', () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock('~/hooks/MCP/useMCPServerManager', () => ({
  useMCPServerManager: jest.fn(),
}));

jest.mock('~/hooks/Agents/useGetAgentsConfig', () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock('~/hooks/Agents/useAgentCapabilities', () => ({
  __esModule: true,
  default: jest.fn(),
}));

/* The hook only carries panel components as NavLink entries; loading their real
 * trees (react-vtree is ESM-only, unresolvable by jest's CJS resolver) adds
 * nothing to this spec, so they become inert stubs. */
jest.mock('~/components/SidePanel/MCPBuilder/MCPBuilderPanel', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('~/components/SidePanel/Agents/AgentPanelSwitch', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('~/components/SidePanel/Bookmarks/BookmarkPanel', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('~/components/SidePanel/Builder/PanelSwitch', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('~/components/SidePanel/Schedules', () => ({
  SchedulePanel: () => null,
}));
jest.mock('~/components/SidePanel/Parameters/Panel', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('~/components/SidePanel/Memories', () => ({
  MemoryPanel: () => null,
}));
jest.mock('~/components/SidePanel/Files/Panel', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('~/components/Prompts', () => ({
  PromptsAccordion: () => null,
}));
jest.mock('~/components/Skills', () => ({
  SkillsAccordion: () => null,
}));

import { useAuthContext } from '~/hooks/AuthContext';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useMCPServerManager } from '~/hooks/MCP/useMCPServerManager';
import useGetAgentsConfig from '~/hooks/Agents/useGetAgentsConfig';
import useAgentCapabilities from '~/hooks/Agents/useAgentCapabilities';

const useAuthContextMock = useAuthContext as unknown as jest.Mock;
const useHasAccessMock = useHasAccess as unknown as jest.Mock;
const useMCPServerManagerMock = useMCPServerManager as unknown as jest.Mock;
const useGetAgentsConfigMock = useGetAgentsConfig as unknown as jest.Mock;
const useAgentCapabilitiesMock = useAgentCapabilities as unknown as jest.Mock;

function mockRole(role: string) {
  useAuthContextMock.mockReturnValue({ user: { id: 'user-1', role } });
}

/** Grants every permission unless a test denies one explicitly. */
let deniedPermissions: string[] = [];

function mockMCPServers(serverNames: string[]) {
  useMCPServerManagerMock.mockReturnValue({
    availableMCPServers: serverNames.map((serverName) => ({
      serverName,
      config: { type: 'sse', url: 'http://mcp' },
      effectivePermissions: 15,
    })),
  });
}

function navLinks() {
  const { result } = renderHook(() =>
    useSideNavLinks({
      hidePanel: () => undefined,
      keyProvided: true,
      endpoint: EModelEndpoint.openAI,
      endpointType: null,
      interfaceConfig: { parameters: true },
      endpointsConfig: { openAI: {} } as never,
    }),
  );
  return result.current;
}

function navLinkIds() {
  return navLinks().map((link) => link.id);
}

describe('useSideNavLinks admin-only entries (TASK-144/145)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    deniedPermissions = [];
    mockRole(SystemRoles.USER);
    mockMCPServers(['jurisprudencia']);
    useHasAccessMock.mockImplementation(
      ({
        permissionType,
        permission,
      }: {
        permissionType: PermissionTypes;
        permission: Permissions;
      }) => !deniedPermissions.includes(`${permissionType}.${permission}`),
    );
    useGetAgentsConfigMock.mockReturnValue({ agentsConfig: undefined, endpointsConfig: {} });
    useAgentCapabilitiesMock.mockReturnValue({ skillsEnabled: false });
  });

  test('common user does not see Configurações MCP even with MCP grants and servers', () => {
    expect(navLinkIds()).not.toContain('mcp-builder');
  });

  test('common user does not see Parâmetros even with parameters enabled on a param endpoint', () => {
    expect(navLinkIds()).not.toContain('parameters');
  });

  test('common user keeps the always-available links (files, hide-panel)', () => {
    const ids = navLinkIds();
    expect(ids).toContain('files');
    expect(ids).toContain('hide-panel');
  });

  test('the files link reads "Files", not "Attach Files" (it lists what was sent)', () => {
    expect(navLinks().find((link) => link.id === 'files')?.title).toBe('com_ui_files');
  });

  test('custom (non-system) roles are treated as common users', () => {
    mockRole('COLABORADOR');
    const ids = navLinkIds();
    expect(ids).not.toContain('mcp-builder');
    expect(ids).not.toContain('parameters');
  });

  test('admin keeps Configurações MCP with servers available', () => {
    mockRole(SystemRoles.ADMIN);
    expect(navLinkIds()).toContain('mcp-builder');
  });

  test('admin keeps Parâmetros with parameters enabled on a param endpoint', () => {
    mockRole(SystemRoles.ADMIN);
    expect(navLinkIds()).toContain('parameters');
  });

  test('admin loses Configurações MCP when the original gates fail (no servers, no create)', () => {
    mockRole(SystemRoles.ADMIN);
    mockMCPServers([]);
    deniedPermissions = [`${PermissionTypes.MCP_SERVERS}.${Permissions.CREATE}`];
    expect(navLinkIds()).not.toContain('mcp-builder');
  });
});
