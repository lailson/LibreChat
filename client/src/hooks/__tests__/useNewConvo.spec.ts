import { renderHook, act } from '@testing-library/react';
import { Constants, EModelEndpoint, LocalStorageKeys } from 'librechat-data-provider';
import type { TConversation } from 'librechat-data-provider';

const mockDeleteFiles = jest.fn();
const mockSetFiles = jest.fn();
const mockRemoveTabAttachmentPresence = jest.fn();
const mockCollectForeignAttachmentClaims = jest.fn(
  (_excludeDraftIds: string[], _excludeOwnPane?: number | 'tab') => new Set(mockForeignClaims),
);
const mockForeignClaims = new Set<string>();
const mockMarkedPasteIds = new Set<string>();
const mockPendingDiscardIds = new Set<string>();
const mockStorePendingDiscardIds = jest.fn((_index: number, ids: string[]) => {
  mockPendingDiscardIds.clear();
  ids.forEach((id) => mockPendingDiscardIds.add(id));
});
const mockFiles = new Map<
  string,
  {
    file_id: string;
    temp_file_id?: string;
    filepath?: string;
    source?: string;
    embedded?: boolean;
    attached?: boolean;
    progress?: number;
  }
>();

const mockNavigate = jest.fn();
const mockSetConversation = jest.fn();
const mockHasSetConversation = { current: false };
/** `undefined` is the cold window: `/api/endpoints` has not answered yet. */
let mockEndpointsData: Record<string, unknown> | undefined = {};
let mockLastConversationSetup: Partial<TConversation> | undefined;
const passthroughBuild = ({ conversation }: { conversation: TConversation }) => conversation;
const mockBuildDefaultConvo = jest.fn(passthroughBuild);
const mockGetDefaultEndpoint = jest.fn((_args: unknown): string | undefined => undefined);
let mockLocation = { pathname: '/', search: '' };

jest.mock('react-router-dom', () => ({
  matchPath: jest.requireActual('react-router-dom').matchPath,
  useNavigate: () => mockNavigate,
  useLocation: () => mockLocation,
}));

jest.mock('recoil', () => ({
  useRecoilState: () => [mockFiles, mockSetFiles],
  useRecoilValue: (key: string) => {
    if (key === 'saveDrafts') {
      return false;
    }
    if (key === 'saveBadgesState') {
      return true;
    }
    return null;
  },
  useSetRecoilState: () => jest.fn(),
  useRecoilCallback: (factory: () => unknown) => factory(),
}));
jest.mock('librechat-data-provider/react-query', () => ({
  useGetModelsQuery: () => ({ data: {} }),
}));

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
}));

jest.mock('~/utils', () => ({
  ...jest.requireActual('~/utils/createChatSearchParams'),
  buildDefaultConvo: (args: { conversation: TConversation }) => mockBuildDefaultConvo(args),
  requestChatFocus: jest.fn(),
  updateLastSelectedModel: jest.fn(),
  getLocalStorageItems: () => ({ lastConversationSetup: mockLastConversationSetup }),
  getDefaultModelSpec: () => ({}),
  getDefaultEndpoint: (args: unknown) => mockGetDefaultEndpoint(args),
  getModelSpecPreset: jest.fn(),
  hasModelSelection: () => false,
  isPastedTextFileMarked: (fileId?: string | null) =>
    fileId != null && mockMarkedPasteIds.has(fileId),
  collectForeignAttachmentClaims: (excludeDraftIds: string[], excludeOwnPane?: number | 'tab') =>
    mockCollectForeignAttachmentClaims(excludeDraftIds, excludeOwnPane),
  getNewConversationDraftId: (index = 0) => (index === 0 ? 'new' : `new:${index}`),
  getPendingDraftId: (index = 0) => (index === 0 ? 'pending' : `pending:${index}`),
  renewNewConversationDraftToken: jest.fn(),
  removeTabAttachmentPresence: (...args: unknown[]) => mockRemoveTabAttachmentPresence(...args),
  loadPendingDiscardIds: () => [...mockPendingDiscardIds],
  storePendingDiscardIds: (index: number, ids: string[]) => mockStorePendingDiscardIds(index, ids),
  scheduleRetainedFileDeletionRetry: jest.fn(),
  retainFileDeletion: jest.fn(),
  failedFileIdsFrom: () => [],
  logger: { log: jest.fn() },
}));

jest.mock('~/data-provider', () => ({
  useDeleteFilesMutation: () => ({ mutateAsync: mockDeleteFiles }),
  useGetEndpointsQuery: () => ({ data: mockEndpointsData }),
  useGetStartupConfig: () => ({ data: {} }),
}));

jest.mock('../Conversations/useNavigateToConvo', () => ({
  __esModule: true,
  supersedeNavigation: jest.fn(),
}));
jest.mock('../Conversations/useGetConversation', () => ({
  __esModule: true,
  default: () => () => null,
}));
jest.mock('../Assistants/useAssistantListMap', () => ({
  __esModule: true,
  default: () => ({}),
}));
jest.mock('../Files/useFileHandling', () => ({ clearUploadRecovery: jest.fn() }));
jest.mock('../useChatBadges', () => ({ useResetChatBadges: () => jest.fn() }));
jest.mock('../Agents', () => ({ useApplyModelSpecEffects: () => jest.fn() }));
jest.mock('../Audio', () => ({ usePauseGlobalAudio: () => ({ pauseGlobalAudio: jest.fn() }) }));
jest.mock('~/Providers', () => ({ useAgentsMapContext: () => ({}) }));
jest.mock('~/hooks', () => ({ useHasAccess: () => true }));
jest.mock('~/store', () => ({
  __esModule: true,
  default: {
    defaultPreset: 'defaultPreset',
    saveBadgesState: 'saveBadgesState',
    saveDrafts: 'saveDrafts',
    filesByIndex: () => 'filesByIndex',
    submissionByIndex: () => 'submissionByIndex',
    useClearConvoState: () => jest.fn(),
    useSetConversationAtom: () => ({
      hasSetConversation: mockHasSetConversation,
      setConversation: mockSetConversation,
    }),
  },
}));

import useNewConvo, { clearInheritedAgentWorkspace, getConversationSearch } from '../useNewConvo';

describe('clearInheritedAgentWorkspace', () => {
  const workspaceBinding = [{ environmentId: 'machine-a', workspaceId: 'project-a' }];

  it('clears a workspace inherited by a new chat when the agent changes', () => {
    expect(
      clearInheritedAgentWorkspace(
        {
          conversationId: Constants.NEW_CONVO,
          endpoint: EModelEndpoint.agents,
          agent_id: 'agent-b',
          codeWorkspaces: workspaceBinding,
        } as TConversation,
        { agent_id: 'agent-a' } as TConversation,
      ).codeWorkspaces,
    ).toBeUndefined();
  });

  it('preserves an existing conversation workspace binding', () => {
    expect(
      clearInheritedAgentWorkspace(
        {
          conversationId: 'conversation-1',
          endpoint: EModelEndpoint.agents,
          agent_id: 'agent-b',
          codeWorkspaces: workspaceBinding,
        } as TConversation,
        { agent_id: 'agent-a' } as TConversation,
      ).codeWorkspaces,
    ).toEqual(workspaceBinding);
  });

  it('preserves a new-chat workspace binding when the agent is unchanged', () => {
    expect(
      clearInheritedAgentWorkspace(
        {
          conversationId: Constants.NEW_CONVO,
          endpoint: EModelEndpoint.agents,
          agent_id: 'agent-a',
          codeWorkspaces: workspaceBinding,
        } as TConversation,
        { agent_id: 'agent-a' } as TConversation,
      ).codeWorkspaces,
    ).toEqual(workspaceBinding);
  });
});

describe('getConversationSearch', () => {
  const newConvo = { conversationId: Constants.NEW_CONVO } as TConversation;

  /** #380: the marketplace keeps its search text in `q`, which the chat reads as a prompt. */
  it('starts a chat from the agent marketplace without the search query', () => {
    const marketplace = new URLSearchParams('q=labs.prompt&agent_id=agent_1');

    expect(getConversationSearch(marketplace, '/agents', newConvo)).toBe('');
    expect(getConversationSearch(marketplace, '/agents/promoted', newConvo)).toBe('');
  });

  it('keeps chat intent the chat route has not consumed yet', () => {
    const chat = new URLSearchParams('prompt=hello&submit=true');

    expect(getConversationSearch(chat, '/c/new', newConvo)).toBe('?prompt=hello&submit=true');
    expect(getConversationSearch(chat, '/c', newConvo)).toBe('?prompt=hello&submit=true');
  });

  it('carries only the keys the chat route reads as intent', () => {
    const chat = new URLSearchParams('q=hi&model=gpt-4o&utm_source=mail&agent_view=grid');

    expect(getConversationSearch(chat, '/c/new', newConvo)).toBe('?q=hi&model=gpt-4o');
  });

  it('leaves chat intent behind when switching to an existing conversation', () => {
    const existing = { conversationId: 'convo_1' } as TConversation;
    const chat = new URLSearchParams('prompt=hello&submit=true');

    expect(getConversationSearch(chat, '/c/new', existing)).toBe('');
    expect(getConversationSearch(chat, '/c/convo_2', existing)).toBe('');
  });

  /** The chat route's first load of `/c/convo_1?prompt=…` sets the conversation the URL names. */
  it('keeps chat intent for the conversation the chat route already shows', () => {
    const existing = { conversationId: 'convo_1' } as TConversation;
    const chat = new URLSearchParams('prompt=hello&submit=true&projectId=p');

    expect(getConversationSearch(chat, '/c/convo_1', existing)).toBe('?prompt=hello&submit=true');
  });

  it('sets the project of a new conversation from any page', () => {
    const convo = { ...newConvo, chatProjectId: 'project_1' } as TConversation;

    expect(getConversationSearch(new URLSearchParams('q=x'), '/agents', convo)).toBe(
      '?projectId=project_1',
    );
    expect(getConversationSearch(new URLSearchParams('projectId=old'), '/c/new', convo)).toBe(
      '?projectId=project_1',
    );
  });

  it('drops a stale project when switching to an existing conversation', () => {
    const existing = { conversationId: 'convo_1', chatProjectId: 'project_1' } as TConversation;

    expect(getConversationSearch(new URLSearchParams('projectId=p'), '/c/new', existing)).toBe('');
  });
});

describe('useNewConvo route wiring', () => {
  const marketplaceTemplate = {
    conversationId: Constants.NEW_CONVO as string,
    endpoint: EModelEndpoint.agents,
    agent_id: 'agent_1',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockFiles.clear();
  });

  afterEach(() => {
    mockLocation = { pathname: '/', search: '' };
    mockHasSetConversation.current = false;
    mockEndpointsData = {};
    mockLastConversationSetup = undefined;
    mockBuildDefaultConvo.mockImplementation(passthroughBuild);
    mockGetDefaultEndpoint.mockImplementation(() => undefined);
    localStorage.clear();
  });

  /** #380: the route and its query come from the router at the time the chat starts. */
  it('starts a chat from the marketplace search on /c/new without its query', () => {
    mockLocation = { pathname: '/agents', search: '?q=labs.prompt&agent_id=agent_1' };
    const { result } = renderHook(() => useNewConvo());

    act(() => {
      result.current.newConversation({
        template: marketplaceTemplate,
        preset: marketplaceTemplate,
      });
    });

    expect(mockNavigate).toHaveBeenCalledWith(`/c/${Constants.NEW_CONVO}`);
  });

  it('keeps an unconsumed prompt when the chat starts from a chat route', () => {
    mockLocation = { pathname: `/c/${Constants.NEW_CONVO}`, search: '?prompt=hello&submit=true' };
    const { result } = renderHook(() => useNewConvo());

    act(() => {
      result.current.newConversation({
        template: marketplaceTemplate,
        preset: marketplaceTemplate,
      });
    });

    expect(mockNavigate).toHaveBeenCalledWith(`/c/${Constants.NEW_CONVO}?prompt=hello&submit=true`);
  });

  it("keeps a deep link's prompt when the chat route first loads its conversation", () => {
    mockLocation = { pathname: '/c/abc', search: '?prompt=x&submit=true' };
    const existing = { conversationId: 'abc', endpoint: EModelEndpoint.agents, agent_id: 'a' };
    const { result } = renderHook(() => useNewConvo());

    act(() => {
      result.current.newConversation({ template: existing, preset: existing, modelsData: {} });
    });

    expect(mockNavigate).toHaveBeenCalledWith('/c/abc?prompt=x&submit=true', { replace: true });
  });

  /** Production, 10/11: the marketplace opened directly (new tab, link or reload) started a chat
   * before the chat route had loaded; its first-load init replaced the agent with the default. */
  it('marks the conversation as set so the chat route does not replace it', () => {
    mockLocation = { pathname: '/agents', search: '' };
    const { result } = renderHook(() => useNewConvo());

    act(() => {
      result.current.newConversation({
        template: marketplaceTemplate,
        preset: marketplaceTemplate,
      });
    });

    expect(mockHasSetConversation.current).toBe(true);
  });

  /** Production, 30/11 (#625): "New chat" clicked right after login, before the endpoints
   * config arrived, built a chat with no endpoint. Marking it set kept the chat route from
   * applying the default spec once the config loaded: no model and no textarea until reload. */
  it('leaves a chat built without an endpoint for the chat route to initialize', async () => {
    mockLocation = { pathname: `/c/${Constants.NEW_CONVO}`, search: '' };
    const { result } = renderHook(() => useNewConvo());

    await act(async () => {
      result.current.newConversation();
    });

    expect(mockHasSetConversation.current).toBe(false);
  });

  /** The real defaults, against the endpoints config the cold window actually has. */
  /** A returning user's last setup, where the real defaults read it. */
  const storeSetup = (setup?: Partial<TConversation>) => {
    mockLastConversationSetup = setup;
    if (setup) {
      localStorage.setItem(`${LocalStorageKeys.LAST_CONVO_SETUP}_0`, JSON.stringify(setup));
    }
  };

  const useRealDefaults = () => {
    const actualBuild = jest.requireActual('~/utils/buildDefaultConvo').default;
    const actualGetDefaultEndpoint = jest.requireActual('~/utils/getDefaultEndpoint').default;
    mockBuildDefaultConvo.mockImplementation(actualBuild);
    mockGetDefaultEndpoint.mockImplementation(actualGetDefaultEndpoint);
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  };

  /** #625, review: the marketplace opened directly starts its chat before `/api/endpoints`
   * answers. The default build found no `agents` in the empty config and wrote `endpoint: null`
   * over the agent's, which left the chat for the chat route to fill with the default spec. */
  it.each([
    ['no stored setup', undefined],
    ['a stored setup on another endpoint', { endpoint: EModelEndpoint.openAI, model: 'gpt-x' }],
  ])('keeps the agent a marketplace chat starts before the endpoints load (%s)', (_, stored) => {
    useRealDefaults();
    mockEndpointsData = undefined;
    storeSetup(stored);
    mockLocation = { pathname: '/agents', search: '' };
    const { result } = renderHook(() => useNewConvo());

    act(() => {
      result.current.newConversation({
        template: marketplaceTemplate,
        preset: marketplaceTemplate,
      });
    });

    expect(mockSetConversation).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: EModelEndpoint.agents, agent_id: 'agent_1' }),
    );
    expect(mockHasSetConversation.current).toBe(true);
  });

  /** #625, review: a returning user's stored setup names an endpoint the cold window cannot
   * check, and the chat built on it has no models. It is a guess, not the user's choice in
   * this chat, so the chat route still applies the default spec once the config loads. */
  it('leaves a chat built on a stored setup before the endpoints load for the chat route', () => {
    useRealDefaults();
    mockEndpointsData = undefined;
    storeSetup({ endpoint: EModelEndpoint.openAI, model: 'gpt-x' });
    mockLocation = { pathname: `/c/${Constants.NEW_CONVO}`, search: '' };
    const { result } = renderHook(() => useNewConvo());

    act(() => {
      result.current.newConversation();
    });

    expect(mockSetConversation).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: EModelEndpoint.openAI }),
    );
    expect(mockHasSetConversation.current).toBe(false);
  });
});

describe('useNewConvo reset cleanup', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDeleteFiles.mockResolvedValue({});
    mockForeignClaims.clear();
    mockMarkedPasteIds.clear();
    mockPendingDiscardIds.clear();
    mockFiles.clear();
    mockFiles.set('claimed-file', {
      file_id: 'claimed-file',
      temp_file_id: 'client-claimed-file',
      filepath: '/uploads/claimed-file.txt',
      source: 'local',
    });
    mockFiles.set('own-file', {
      file_id: 'own-file',
      temp_file_id: 'client-own-file',
      filepath: '/uploads/own-file.txt',
      source: 'local',
    });
  });

  it('does not delete a file claimed by another tab but deletes an unclaimed file', () => {
    mockForeignClaims.add('claimed-file');
    const { result } = renderHook(() => useNewConvo(2));

    act(() => {
      result.current.newConversation();
    });

    expect(mockCollectForeignAttachmentClaims).toHaveBeenCalledWith(['new:2', 'pending:2'], 2);
    expect(mockRemoveTabAttachmentPresence).toHaveBeenCalledWith(expect.any(Array), 2);

    expect(mockDeleteFiles).toHaveBeenCalledWith({
      files: [
        {
          file_id: 'own-file',
          embedded: false,
          filepath: '/uploads/own-file.txt',
          source: 'local',
        },
      ],
    });
  });

  it('defers an in-flight generated paste when drafts are disabled', () => {
    /** Direct `newConversation()` callers never pass through useNewChat, so this reset is the only
     * thing that can remember an upload with no filepath yet: nothing else would be left to delete
     * the server record once the request finally lands. */
    mockFiles.clear();
    mockFiles.set('inflight-paste', {
      file_id: 'inflight-paste',
      attached: false,
      progress: 0,
    });
    mockMarkedPasteIds.add('inflight-paste');
    const { result } = renderHook(() => useNewConvo());

    act(() => {
      result.current.newConversation();
    });

    expect(mockStorePendingDiscardIds).toHaveBeenCalledWith(0, ['inflight-paste']);
    expect(mockPendingDiscardIds).toEqual(new Set(['inflight-paste']));
  });
});
