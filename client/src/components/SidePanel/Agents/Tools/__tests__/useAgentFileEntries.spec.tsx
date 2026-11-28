import React from 'react';
import { renderHook } from '@testing-library/react';
import { useForm, FormProvider } from 'react-hook-form';
import type { TFile } from 'librechat-data-provider';
import type { ExtendedFile } from '~/common';
import { useAgentFileEntries } from '../hooks';

const mockAgentFiles: { data?: TFile[]; fetchStatus: 'fetching' | 'idle' } = {
  data: [],
  fetchStatus: 'idle',
};
let mockFileMap: Record<string, TFile | undefined> = {};

jest.mock('librechat-data-provider/react-query', () => ({
  useUpdateUserPluginsMutation: () => ({ mutate: jest.fn() }),
}));

jest.mock('@librechat/client', () => ({
  useToastContext: () => ({ showToast: jest.fn() }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useHasAccess: () => true,
  useHasMemoryAccess: () => true,
}));

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'u1' } }),
}));

jest.mock('~/Providers', () => ({
  useAgentPanelContext: () => ({}),
  useFileMapContext: () => mockFileMap,
}));

jest.mock('~/data-provider', () => ({
  useVerifyAgentToolAuth: () => ({ data: undefined }),
  useGetAgentFiles: () => mockAgentFiles,
}));

const AGENT_ID = 'agent_esquenta';
const FILE_ID = 'file-context-1';

const storedFile = {
  file_id: FILE_ID,
  filename: 'cardapio.md',
  type: 'text/markdown',
  filepath: '/uploads/temp/cardapio.md',
  bytes: 120,
  source: 'text',
} as TFile;

function render(agent: Record<string, unknown>) {
  return renderHook(() => useAgentFileEntries(), {
    wrapper: function Wrapper({ children }: { children: React.ReactNode }) {
      const methods = useForm({ defaultValues: { id: AGENT_ID, agent } });
      return <FormProvider {...methods}>{children}</FormProvider>;
    },
  });
}

const contextAgent = {
  id: AGENT_ID,
  tool_resources: { context: { file_ids: [FILE_ID] } },
};

describe('useAgentFileEntries', () => {
  beforeEach(() => {
    mockFileMap = {};
    mockAgentFiles.data = [];
    mockAgentFiles.fetchStatus = 'idle';
  });

  it('names a context file the agent files query returned', () => {
    mockAgentFiles.data = [storedFile];

    const { result } = render(contextAgent);

    expect(result.current.contextFiles).toHaveLength(1);
    expect(result.current.contextFiles[0][1].filename).toBe('cardapio.md');
  });

  it('labels a file the server did not return as unavailable instead of leaving it nameless', () => {
    const { result } = render(contextAgent);

    const [[id, file]] = result.current.contextFiles;
    expect(id).toBe(FILE_ID);
    expect(file.file_id).toBe(FILE_ID);
    expect(file.filename).toBe('com_ui_file_unavailable');
  });

  it('labels the entry as loading while the agent files query is still in flight', () => {
    mockAgentFiles.data = undefined;
    mockAgentFiles.fetchStatus = 'fetching';

    const { result } = render(contextAgent);

    expect(result.current.contextFiles[0][1].filename).toBe('com_ui_loading');
  });

  it('resolves entries that reached the form already built but without a name', () => {
    mockAgentFiles.data = [storedFile];
    const unresolved: [string, ExtendedFile] = [
      FILE_ID,
      { file_id: FILE_ID, type: '', filename: '', size: 1, progress: 1, filepath: 'agents' },
    ];

    const { result } = render({
      ...contextAgent,
      context_files: [unresolved],
      knowledge_files: [],
      code_files: [],
    });

    expect(result.current.contextFiles[0][1].filename).toBe('cardapio.md');
    expect(result.current.contextFiles[0][1].type).toBe('text/markdown');
  });

  it("keeps the user's own record, which can preview, over the reduced agent listing", () => {
    const { filepath: _filepath, ...listed } = storedFile;
    mockAgentFiles.data = [listed as TFile];
    mockFileMap = { [FILE_ID]: storedFile };

    const { result } = render(contextAgent);

    expect(result.current.contextFiles[0][1].filepath).toBe('/uploads/temp/cardapio.md');
    expect(result.current.contextFiles[0][1].preview).toBe('/uploads/temp/cardapio.md');
  });
});
