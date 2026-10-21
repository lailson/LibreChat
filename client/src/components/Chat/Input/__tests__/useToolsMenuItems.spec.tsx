import { RecoilRoot } from 'recoil';
import { renderHook } from '@testing-library/react';
import { PermissionTypes } from 'librechat-data-provider';
import useToolsMenuItems from '../useToolsMenuItems';

const renderToolsMenu = (props: { enabled: boolean }) =>
  renderHook(() => useToolsMenuItems(props), { wrapper: RecoilRoot });

const toolToggle = () => ({
  toggleState: false,
  debouncedChange: jest.fn(),
  isPinned: false,
  setIsPinned: jest.fn(),
  authData: undefined,
});

let mockContext: Record<string, unknown>;
let mockCapabilities: Record<string, boolean>;
let mockAccess: Partial<Record<string, boolean>>;
let mockInterface: Record<string, unknown> | undefined;
let mockStartupLoaded: boolean;

jest.mock('~/Providers', () => ({
  useBadgeRowContext: () => mockContext,
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({
    data: mockStartupLoaded ? { interface: mockInterface } : undefined,
  }),
}));

jest.mock('~/hooks/Roles/useHasAccess', () => ({
  __esModule: true,
  default: ({ permissionType }: { permissionType: string }) => mockAccess[permissionType] ?? true,
}));

/* The real chat file search hook, so the flag and the grant are both read for real. */
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useAgentCapabilities: () => mockCapabilities,
  useHasAccess: ({ permissionType }: { permissionType: string }) =>
    mockAccess[permissionType] ?? true,
  useChatFileSearchAccess: () =>
    jest.requireActual('~/hooks/Files/useChatFileSearchAccess').default(),
}));

jest.mock('~/components/Chat/Input/ArtifactsSubMenu', () => () => null);
jest.mock('~/components/Chat/Input/MCPSubMenu', () => () => null);

const setup = () => ({
  webSearch: toolToggle(),
  artifacts: toolToggle(),
  fileSearch: toolToggle(),
  codeInterpreter: toolToggle(),
  agentsConfig: { capabilities: [] },
  mcpServerManager: { availableMCPServers: [{ name: 'srv-1' }] },
  // Sem codeApiKeyForm DE PROPÓSITO: a base 0.8.6 removeu-o do provider
  // (sandbox auth é server-side). O mock antigo o fornecia — teste verde
  // com o hook destruindo o que o provider real não dava: crash de
  // produção invisível para a suíte. O mock agora espelha o provider.
  searchApiKeyForm: { setIsDialogOpen: jest.fn(), menuTriggerRef: { current: null } },
});

describe('useToolsMenuItems', () => {
  beforeEach(() => {
    mockContext = setup();
    mockCapabilities = {
      codeEnabled: true,
      webSearchEnabled: true,
      artifactsEnabled: true,
      fileSearchEnabled: true,
    };
    mockAccess = {};
    mockInterface = {};
    mockStartupLoaded = true;
  });

  it('returns an empty list when disabled', () => {
    const { result } = renderToolsMenu({ enabled: false });
    expect(result.current).toEqual([]);
  });

  it('returns all five tool items when everything is enabled and permitted', () => {
    const { result } = renderToolsMenu({ enabled: true });
    expect(result.current).toHaveLength(5);
  });

  it('omits web search when the capability is disabled', () => {
    mockCapabilities.webSearchEnabled = false;
    const { result } = renderToolsMenu({ enabled: true });
    expect(result.current).toHaveLength(4);
  });

  it('omits file search when the user lacks permission', () => {
    mockAccess[PermissionTypes.FILE_SEARCH] = false;
    const { result } = renderToolsMenu({ enabled: true });
    expect(result.current).toHaveLength(4);
  });

  it('omits file search when interface.chatFileSearch is false', () => {
    mockInterface = { chatFileSearch: false };
    const { result } = renderToolsMenu({ enabled: true });
    expect(result.current).toHaveLength(4);
  });

  it('omits file search until the startup config has loaded', () => {
    mockStartupLoaded = false;
    const { result } = renderToolsMenu({ enabled: true });
    expect(result.current).toHaveLength(4);
  });

  it('keeps file search when interface.chatFileSearch is true', () => {
    mockInterface = { chatFileSearch: true };
    const { result } = renderToolsMenu({ enabled: true });
    expect(result.current).toHaveLength(5);
  });

  it('omits the MCP item when no servers are available', () => {
    (mockContext.mcpServerManager as { availableMCPServers: unknown[] }).availableMCPServers = [];
    const { result } = renderToolsMenu({ enabled: true });
    expect(result.current).toHaveLength(4);
  });

  it('returns only artifacts when all other tools are disabled', () => {
    mockCapabilities = {
      codeEnabled: false,
      webSearchEnabled: false,
      artifactsEnabled: true,
      fileSearchEnabled: false,
    };
    (mockContext.mcpServerManager as { availableMCPServers: unknown[] }).availableMCPServers = [];
    const { result } = renderToolsMenu({ enabled: true });
    expect(result.current).toHaveLength(1);
  });
});
