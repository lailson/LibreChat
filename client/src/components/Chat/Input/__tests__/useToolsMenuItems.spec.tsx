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
let mockFileSearchAvailable: boolean | undefined;

jest.mock('~/Providers', () => ({
  useBadgeRowContext: () => mockContext,
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { interface: {} } }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useAgentCapabilities: () => mockCapabilities,
  useHasAccess: ({ permissionType }: { permissionType: string }) =>
    mockAccess[permissionType] ?? true,
  /* The hook folds the FILE_SEARCH grant in; it has its own spec. */
  useFileSearchAvailable: () =>
    mockAccess[jest.requireActual('librechat-data-provider').PermissionTypes.FILE_SEARCH] === false
      ? false
      : mockFileSearchAvailable,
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
    mockFileSearchAvailable = true;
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

  it('omits web search when the active spec refuses it', () => {
    mockContext = { ...setup(), webSearchDenied: true };
    const { result } = renderToolsMenu({ enabled: true });
    expect(result.current).toHaveLength(4);
  });

  it('omits file search when the user lacks permission', () => {
    mockAccess[PermissionTypes.FILE_SEARCH] = false;
    const { result } = renderToolsMenu({ enabled: true });
    expect(result.current).toHaveLength(4);
  });

  it.each([
    ['unavailable in chat', false],
    ['not known yet', undefined],
  ])('omits file search while it is %s', (_label, available) => {
    mockFileSearchAvailable = available;
    const { result } = renderToolsMenu({ enabled: true });
    expect(result.current).toHaveLength(4);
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
