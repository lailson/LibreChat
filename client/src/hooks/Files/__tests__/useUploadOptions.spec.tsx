import { RecoilRoot } from 'recoil';
import { renderHook } from '@testing-library/react';
import { Tools, EToolResources } from 'librechat-data-provider';
import useUploadOptions from '../useUploadOptions';

const mockDragDropContext = {
  conversationId: 'convo-1',
  get agentId() {
    return mockAgentId;
  },
  endpoint: 'agents',
  endpointType: 'custom',
  useResponsesApi: undefined,
};
let mockProvider: string | undefined = 'Custom Provider';
/* Saved agent ids carry the `agent_` prefix; anything else reads as ephemeral. */
let mockAgentId: string | undefined = 'agent_saved01';
let mockTools: string[] = [];
let mockFileSearchEnabled = false;
let mockInterface: Record<string, unknown> = {};

jest.mock('~/Providers', () => ({
  useDragDropContext: () => mockDragDropContext,
}));
jest.mock('~/hooks/Agents/useGetAgentsConfig', () => ({
  __esModule: true,
  default: () => ({ agentsConfig: {} }),
}));
jest.mock('~/hooks/Agents/useAgentCapabilities', () => ({
  __esModule: true,
  default: () => ({
    fileSearchEnabled: mockFileSearchEnabled,
    codeEnabled: false,
    contextEnabled: false,
  }),
}));
jest.mock('~/hooks/Agents/useAgentToolPermissions', () => ({
  __esModule: true,
  default: (agentId?: string | null) => ({
    provider: mockProvider,
    tools: mockTools,
    chatFileSearchEnabled: jest
      .requireActual('~/hooks/Files/useChatFileSearchAccess')
      .useChatFileSearchEnabled(agentId),
  }),
}));
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { interface: mockInterface } }),
  useGetFileConfig: () => ({
    data: jest
      .requireActual('librechat-data-provider')
      .mergeFileConfig({ endpoints: { 'Custom Provider': { legacyFileUploadUX: true } } }),
    isError: false,
    isPaused: false,
    isSuccess: true,
  }),
}));

const render = () => renderHook(() => useUploadOptions(), { wrapper: RecoilRoot });

describe('useUploadOptions endpoint resolution', () => {
  it('applies the agent provider policy rather than the agents entry', () => {
    /* An agent conversation carries endpoint `agents`, but a named custom provider
     * configures its own entry. Reading the conversation endpoint missed it, so a
     * provider that opted into the chooser was treated as unified. */
    mockProvider = 'Custom Provider';

    const { result } = render();

    expect(result.current.isUnifiedMode).toBe(false);
  });

  it('falls back to the conversation endpoint when no provider is resolved', () => {
    mockProvider = undefined;
    mockAgentId = undefined;

    const { result } = render();

    expect(result.current.isUnifiedMode).toBe(true);
  });

  it('withholds resolution until the saved agent provider lands', () => {
    /* Falling back to the agents entry meanwhile reports a settled answer drawn from the
     * wrong record, so an upload routes on a policy the server will not apply. */
    mockProvider = undefined;
    mockAgentId = 'agent_saved01';

    const { result } = render();

    expect(result.current.isConfigResolved).toBe(false);
  });

  it('does not wait on a provider an ephemeral agent will never have', () => {
    mockProvider = undefined;
    mockAgentId = 'ephemeral-convo-1';

    const { result } = render();

    expect(result.current.isConfigResolved).toBe(true);
  });
});

describe('useUploadOptions with interface.chatFileSearch', () => {
  const pdf = () => [new File(['%PDF'], 'doc.pdf', { type: 'application/pdf' })];

  beforeEach(() => {
    mockProvider = undefined;
    mockFileSearchEnabled = true;
    mockTools = [];
  });

  afterAll(() => {
    mockFileSearchEnabled = false;
    mockInterface = {};
  });

  it.each([
    [{}, true],
    [{ chatFileSearch: true }, true],
    [{ chatFileSearch: false }, false],
  ])('offers file search to an ephemeral chat with interface %j: %s', (config, offered) => {
    mockAgentId = 'ephemeral-convo-1';
    mockInterface = config;

    const { result } = render();

    expect(result.current.getOptions(pdf()).includes(EToolResources.file_search)).toBe(offered);
  });

  it('still offers file search to a saved agent that has the tool', () => {
    mockAgentId = 'agent_saved01';
    mockProvider = 'Custom Provider';
    mockTools = [Tools.file_search];
    mockInterface = { chatFileSearch: false };

    const { result } = render();

    expect(result.current.getOptions(pdf())).toContain(EToolResources.file_search);
  });
});
