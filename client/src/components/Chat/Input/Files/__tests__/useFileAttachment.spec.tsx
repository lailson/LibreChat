import React from 'react';
import { RecoilRoot } from 'recoil';
import { act, renderHook } from '@testing-library/react';
import {
  Constants,
  EToolResources,
  EModelEndpoint,
  mergeFileConfig,
} from 'librechat-data-provider';
import type { TEndpointsConfig, Agent } from 'librechat-data-provider';
import useFileAttachment from '../useFileAttachment';
import { ephemeralAgentByConvoId } from '~/store';

const mockEndpointsConfig: TEndpointsConfig = {
  [EModelEndpoint.openAI]: { userProvide: false, order: 0 },
  [EModelEndpoint.agents]: { userProvide: false, order: 1 },
  [EModelEndpoint.assistants]: { userProvide: false, order: 2 },
  Moonshot: { type: EModelEndpoint.custom, userProvide: false, order: 9999 },
};

const defaultFileConfig = mergeFileConfig({
  endpoints: {
    Moonshot: { fileLimit: 5 },
    [EModelEndpoint.agents]: { fileLimit: 20 },
    default: { fileLimit: 10 },
  },
});

let mockFileConfig = defaultFileConfig;
let mockAgentsMap: Record<string, Partial<Agent>> = {};
let mockAgentQueryData: Partial<Agent> | undefined;
let mockProvider: string | undefined;
let mockFileSearchEnabled = false;
const mockRawHandleFileChange = jest.fn();

jest.mock('~/data-provider', () => ({
  useGetEndpointsQuery: () => ({ data: mockEndpointsConfig }),
  useGetFileConfig: ({ select }: { select?: (data: unknown) => unknown }) => ({
    data: select != null ? select(mockFileConfig) : mockFileConfig,
  }),
  useGetAgentByIdQuery: () => ({ data: mockAgentQueryData }),
  useGetStartupConfig: () => ({ data: { sharePointFilePickerEnabled: false } }),
}));

jest.mock('~/Providers', () => ({
  useAgentsMapContext: () => mockAgentsMap,
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useFileHandling: () => ({ handleFileChange: mockRawHandleFileChange }),
  useGetAgentsConfig: () => ({ agentsConfig: { capabilities: [] } }),
  useAgentCapabilities: () => ({
    contextEnabled: false,
    fileSearchEnabled: mockFileSearchEnabled,
    codeEnabled: false,
  }),
  useAgentToolPermissions: () => ({
    fileSearchAllowedByAgent: true,
    codeAllowedByAgent: true,
    provider: mockProvider,
  }),
  useFileSearchAvailable: () => true,
}));

jest.mock('~/hooks/Files/useSharePointFileHandling', () => ({
  __esModule: true,
  default: () => ({
    handleSharePointFiles: jest.fn(),
    isProcessing: false,
    downloadProgress: undefined,
  }),
}));

const renderAttachment = (conversation: Record<string, unknown> | null, disableInputs = false) =>
  renderHook(() => useFileAttachment({ conversation: conversation as never, disableInputs }), {
    wrapper: ({ children }: React.PropsWithChildren) => <RecoilRoot>{children}</RecoilRoot>,
  });

describe('useFileAttachment', () => {
  beforeEach(() => {
    mockRawHandleFileChange.mockClear();
    mockFileSearchEnabled = false;
    mockFileConfig = defaultFileConfig;
    mockAgentsMap = {};
    mockAgentQueryData = undefined;
    mockProvider = undefined;
  });

  describe('tool toggle ownership', () => {
    const renderWithFileSearch = (toggle?: boolean) => {
      mockFileSearchEnabled = true;
      return renderHook(
        () =>
          useFileAttachment({
            conversation: { endpoint: EModelEndpoint.agents, agent_id: 'agent-1' } as never,
            disableInputs: false,
          }),
        {
          wrapper: ({ children }: React.PropsWithChildren) => (
            <RecoilRoot
              initializeState={({ set }) => {
                if (toggle != null) {
                  set(ephemeralAgentByConvoId(Constants.NEW_CONVO), { file_search: toggle });
                }
              }}
            >
              {children}
            </RecoilRoot>
          ),
        },
      );
    };

    const pickFileSearch = (result: ReturnType<typeof renderWithFileSearch>['result']) => {
      const event = {} as React.ChangeEvent<HTMLInputElement>;
      act(() => {
        result.current.items
          .find((item) => item.label === 'com_ui_upload_file_search')
          ?.onClick?.({} as never);
      });
      act(() => result.current.handleFileChange(event));
      return event;
    };

    it('claims the toggle when the click turned it on', () => {
      const { result } = renderWithFileSearch();
      const event = pickFileSearch(result);
      expect(mockRawHandleFileChange).toHaveBeenCalledWith(event, EToolResources.file_search, {
        enabledToolToggle: true,
      });
    });

    it('leaves the toggle unclaimed when it was already on', () => {
      const { result } = renderWithFileSearch(true);
      const event = pickFileSearch(result);
      expect(mockRawHandleFileChange).toHaveBeenCalledWith(
        event,
        EToolResources.file_search,
        undefined,
      );
    });
  });

  describe('availability gating', () => {
    it('is available for an agents endpoint', () => {
      const { result } = renderAttachment({ endpoint: EModelEndpoint.agents, agent_id: 'agent-1' });
      expect(result.current.available).toBe(true);
      expect(result.current.items.length).toBeGreaterThan(0);
    });

    it('is available for a custom endpoint with file support', () => {
      const { result } = renderAttachment({ endpoint: 'Moonshot' });
      expect(result.current.available).toBe(true);
    });

    it('is available for an openAI endpoint', () => {
      const { result } = renderAttachment({ endpoint: EModelEndpoint.openAI });
      expect(result.current.available).toBe(true);
    });

    it('is unavailable with no items for a null conversation', () => {
      const { result } = renderAttachment(null);
      expect(result.current.available).toBe(false);
      expect(result.current.items).toEqual([]);
    });

    it('is unavailable when fileConfig disables the endpoint', () => {
      mockFileConfig = mergeFileConfig({
        endpoints: { [EModelEndpoint.agents]: { disabled: true } },
      });
      const { result } = renderAttachment({ endpoint: EModelEndpoint.agents, agent_id: 'agent-1' });
      expect(result.current.available).toBe(false);
    });

    it('is unavailable when inputs are disabled', () => {
      const { result } = renderAttachment(
        { endpoint: EModelEndpoint.agents, agent_id: 'agent-1' },
        true,
      );
      expect(result.current.available).toBe(false);
    });
  });

  describe('assistants simple mode', () => {
    it('exposes a single attach-files item for assistants', () => {
      const { result } = renderAttachment({ endpoint: EModelEndpoint.assistants });
      expect(result.current.available).toBe(true);
      expect(result.current.items).toHaveLength(1);
      expect(result.current.items[0].label).toBe('com_sidepanel_attach_files');
    });

    it('is unavailable when assistants file upload is disabled', () => {
      mockFileConfig = mergeFileConfig({
        endpoints: { [EModelEndpoint.assistants]: { disabled: true } },
      });
      const { result } = renderAttachment({ endpoint: EModelEndpoint.assistants });
      expect(result.current.available).toBe(false);
    });
  });

  describe('fileLimit resolution', () => {
    it('uses the provider-specific limit for an agent with a Moonshot provider', () => {
      mockAgentsMap = {
        'agent-1': { provider: 'Moonshot', model_parameters: {} } as Partial<Agent>,
      };
      mockProvider = 'Moonshot';
      const { result } = renderAttachment({ endpoint: EModelEndpoint.agents, agent_id: 'agent-1' });
      expect(result.current.fileLimit).toBe(5);
    });

    it('falls back to the agents limit when the agent has no provider config', () => {
      const { result } = renderAttachment({ endpoint: EModelEndpoint.agents });
      expect(result.current.fileLimit).toBe(20);
    });
  });
});
