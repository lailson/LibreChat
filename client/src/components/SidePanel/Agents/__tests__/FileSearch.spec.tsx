import React from 'react';
import { useForm, useWatch, FormProvider } from 'react-hook-form';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { EModelEndpoint, mergeFileConfig, AgentCapabilities } from 'librechat-data-provider';
import type { TEndpointsConfig } from 'librechat-data-provider';
import type { UploadLifecycleCallbacks } from '~/hooks/Files/useFileHandling';
import type { AgentForm } from '~/common';
import FileSearch from '../FileSearch';

const mockEndpointsConfig: TEndpointsConfig = {
  [EModelEndpoint.agents]: { userProvide: false, order: 1 },
  Moonshot: { type: EModelEndpoint.custom, userProvide: false, order: 9999 },
};

let mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });

jest.mock('~/data-provider', () => ({
  useGetEndpointsQuery: () => ({ data: mockEndpointsConfig }),
  useGetFileConfig: ({ select }: { select?: (d: unknown) => unknown }) => ({
    data: select != null ? select(mockFileConfig) : mockFileConfig,
  }),
  useGetStartupConfig: () => ({ data: { sharePointFilePickerEnabled: false } }),
}));

jest.mock('~/hooks', () => ({
  useAgentFileConfig: jest.requireActual('~/hooks/Agents/useAgentFileConfig').default,
  useLocalize: () => (key: string) => key,
  useLazyEffect: () => {},
}));

const mockHandleFiles = jest.fn(
  async (_files: File[], _lifecycle?: UploadLifecycleCallbacks) => true,
);
const mockUseFileHandlingNoChatContext = jest.fn().mockReturnValue({
  handleFileChange: (
    event: React.ChangeEvent<HTMLInputElement>,
    _toolResource?: string,
    lifecycle?: UploadLifecycleCallbacks,
  ) => mockHandleFiles(Array.from(event.target.files ?? []), lifecycle),
  /* The real SharePoint hook hands its downloads here, with whatever lifecycle it forwards. */
  handleFiles: (files: File[], _toolResource?: string, lifecycle?: UploadLifecycleCallbacks) =>
    mockHandleFiles(Array.from(files), lifecycle),
});

jest.mock('~/hooks/Files/useFileHandling', () => ({
  useFileHandlingNoChatContext: (...args: unknown[]) => mockUseFileHandlingNoChatContext(...args),
}));

/* Only the Graph download is faked: the SharePoint hook itself is real, so a lifecycle it
 * failed to forward to `handleFiles` would leave these tests with nothing to call. */
const mockSharePointFile = new File(['pdf'], 'remote.pdf', { type: 'application/pdf' });
jest.mock('~/hooks/Files/useSharePointDownload', () => ({
  __esModule: true,
  default: ({ onFilesDownloaded }: { onFilesDownloaded?: (files: File[]) => Promise<void> }) => ({
    downloadSharePointFiles: async () => {
      await onFilesDownloaded?.([mockSharePointFile]);
    },
    isDownloading: false,
    downloadProgress: null,
    error: null,
  }),
}));

jest.mock('~/components/SharePoint', () => ({
  SharePointPickerDialog: ({
    onFilesSelected,
  }: {
    onFilesSelected: (files: unknown[]) => Promise<void>;
  }) => (
    <button
      type="button"
      aria-label="pick-sharepoint"
      onClick={() => onFilesSelected([{ id: 'sp-1', name: 'remote.pdf' }])}
    />
  ),
}));

jest.mock('~/components/Chat/Input/Files/FileRow', () => () => null);

jest.mock('@ariakit/react', () => ({
  MenuButton: ({ children, ...props }: { children: React.ReactNode }) => (
    <button {...props}>{children}</button>
  ),
}));

jest.mock('@librechat/client', () => ({
  SharePointIcon: () => <span />,
  DropdownPopup: () => null,
  CircleHelpIcon: () => <span />,
  HoverCard: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  HoverCardPortal: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  HoverCardContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  HoverCardTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

type FormMethods = ReturnType<typeof useForm<AgentForm>>;

function Wrapper({
  provider,
  agentId = 'agent-1',
  showFlag = false,
  onMethods,
  children,
}: {
  provider?: string;
  /** The agent the shared form is showing, as `AgentConfig` reads it from `id` */
  agentId?: string;
  /** Renders the form's file search flag, for the tests that read it */
  showFlag?: boolean;
  onMethods?: (methods: FormMethods) => void;
  children: React.ReactNode;
}) {
  const methods = useForm<AgentForm>({
    defaultValues: { id: agentId, provider: provider as AgentForm['provider'] },
  });
  onMethods?.(methods);
  return (
    <FormProvider {...methods}>
      {children}
      {showFlag && <FileSearchFlag control={methods.control} />}
    </FormProvider>
  );
}

function FileSearchFlag({
  control,
}: {
  control: ReturnType<typeof useForm<AgentForm>>['control'];
}) {
  const enabled = useWatch({ control, name: AgentCapabilities.file_search });
  return <output data-testid="file-search-flag">{String(enabled === true)}</output>;
}

const selectFiles = (container: HTMLElement, files: File[]) => {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files } });
};

describe('FileSearch', () => {
  beforeEach(() => {
    mockHandleFiles.mockClear();
  });

  /* Turning file search on is the agent change an upload implies, so it waits for the
   * upload to accept a file: a refused selection must leave the agent as it was. */
  it('turns file search on once the server accepts an uploaded file', async () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    mockHandleFiles.mockResolvedValueOnce(true);
    const { container } = render(
      <Wrapper provider="Moonshot" showFlag>
        <FileSearch agent_id="agent-1" />
      </Wrapper>,
    );
    const pdf = new File(['pdf'], 'doc.pdf', { type: 'application/pdf' });
    selectFiles(container, [pdf]);

    await waitFor(() => expect(mockHandleFiles).toHaveBeenCalledWith([pdf], expect.any(Object)));
    await Promise.resolve();
    /* Dispatched is not accepted: the server can still refuse the file. */
    expect(screen.getByTestId('file-search-flag')).toHaveTextContent('false');

    const lifecycle = mockHandleFiles.mock.calls[0][1];
    act(() => lifecycle?.onSuccess?.('file-1'));
    expect(screen.getByTestId('file-search-flag')).toHaveTextContent('true');
  });

  it('leaves file search off when the server refuses every dispatched file', async () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    mockHandleFiles.mockResolvedValueOnce(true);
    const { container } = render(
      <Wrapper provider="Moonshot" showFlag>
        <FileSearch agent_id="agent-1" />
      </Wrapper>,
    );
    selectFiles(container, [new File(['pdf'], 'doc.pdf', { type: 'application/pdf' })]);

    await waitFor(() => expect(mockHandleFiles).toHaveBeenCalled());
    const lifecycle = mockHandleFiles.mock.calls[0][1];
    act(() => lifecycle?.onError?.('file-1'));
    expect(screen.getByTestId('file-search-flag')).toHaveTextContent('false');
  });

  it('does not turn file search on for a SharePoint pick until the server accepts a file', async () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    render(
      <Wrapper provider="Moonshot" showFlag>
        <FileSearch agent_id="agent-1" />
      </Wrapper>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'pick-sharepoint' }));

    await waitFor(() =>
      expect(mockHandleFiles).toHaveBeenCalledWith([mockSharePointFile], expect.any(Object)),
    );
    await Promise.resolve();
    expect(screen.getByTestId('file-search-flag')).toHaveTextContent('false');

    const lifecycle = mockHandleFiles.mock.calls[0][1];
    act(() => lifecycle?.onSuccess?.('file-sp'));
    expect(screen.getByTestId('file-search-flag')).toHaveTextContent('true');
  });

  it('leaves file search off when the server refuses every SharePoint file', async () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    render(
      <Wrapper provider="Moonshot" showFlag>
        <FileSearch agent_id="agent-1" />
      </Wrapper>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'pick-sharepoint' }));

    await waitFor(() =>
      expect(mockHandleFiles).toHaveBeenCalledWith([mockSharePointFile], expect.any(Object)),
    );
    const lifecycle = mockHandleFiles.mock.calls[0][1];
    act(() => lifecycle?.onError?.('file-sp'));
    expect(screen.getByTestId('file-search-flag')).toHaveTextContent('false');
  });

  /* The form is shared across agents: an upload that finishes after the builder switched to
   * another agent must not turn file search on, or mark dirty, the agent now on screen. */
  it('ignores a success that arrives after the builder switched to another agent', async () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    let methods: FormMethods | undefined;
    const tree = (agentId: string) => (
      <Wrapper
        provider="Moonshot"
        agentId="agent-A"
        showFlag
        onMethods={(m) => {
          methods = m;
        }}
      >
        <FileSearch agent_id={agentId} />
      </Wrapper>
    );
    const { container, rerender } = render(tree('agent-A'));
    selectFiles(container, [new File(['pdf'], 'doc.pdf', { type: 'application/pdf' })]);
    await waitFor(() => expect(mockHandleFiles).toHaveBeenCalled());
    const lifecycleA = mockHandleFiles.mock.calls[0][1];

    act(() => methods?.reset({ id: 'agent-B', provider: 'Moonshot' as AgentForm['provider'] }));
    rerender(tree('agent-B'));
    act(() => lifecycleA?.onSuccess?.('file-a'));

    expect(screen.getByTestId('file-search-flag')).toHaveTextContent('false');
    expect(methods?.formState.dirtyFields[AgentCapabilities.file_search]).toBeUndefined();
  });

  it('leaves file search off when the whole selection is refused', async () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    mockHandleFiles.mockResolvedValueOnce(false);
    const { container } = render(
      <Wrapper provider="Moonshot" showFlag>
        <FileSearch agent_id="agent-1" />
      </Wrapper>,
    );
    selectFiles(container, [new File(['png'], 'photo.png', { type: 'image/png' })]);

    await waitFor(() => expect(mockHandleFiles).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.getByTestId('file-search-flag')).toHaveTextContent('false');
  });

  /* The handler runs from an input event, where nothing awaits it: a failure has to be
   * caught there or it surfaces as an unhandled rejection. */
  it('logs a failed selection and leaves file search off', async () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('processing failed');
    mockHandleFiles.mockRejectedValueOnce(failure);
    const { container } = render(
      <Wrapper provider="Moonshot" showFlag>
        <FileSearch agent_id="agent-1" />
      </Wrapper>,
    );
    selectFiles(container, [new File(['pdf'], 'doc.pdf', { type: 'application/pdf' })]);

    await waitFor(() => expect(consoleError).toHaveBeenCalledWith(expect.any(String), failure));
    expect(screen.getByTestId('file-search-flag')).toHaveTextContent('false');
    consoleError.mockRestore();
  });

  it('renders upload UI when file uploads are not disabled', () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    render(
      <Wrapper provider="Moonshot">
        <FileSearch agent_id="agent-1" />
      </Wrapper>,
    );
    expect(screen.getByText('com_assistants_file_search')).toBeInTheDocument();
  });

  it('returns null when file config is disabled for provider', () => {
    mockFileConfig = mergeFileConfig({
      endpoints: { Moonshot: { disabled: true }, default: { fileLimit: 10 } },
    });
    const { container } = render(
      <Wrapper provider="Moonshot">
        <FileSearch agent_id="agent-1" />
      </Wrapper>,
    );
    expect(container.innerHTML).toBe('');
  });

  it('returns null when agents endpoint config is disabled and no provider config', () => {
    mockFileConfig = mergeFileConfig({
      endpoints: { [EModelEndpoint.agents]: { disabled: true }, default: { fileLimit: 10 } },
    });
    const { container } = render(
      <Wrapper>
        <FileSearch agent_id="agent-1" />
      </Wrapper>,
    );
    expect(container.innerHTML).toBe('');
  });

  it('passes provider as endpointOverride and resolved type as endpointTypeOverride', () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    mockUseFileHandlingNoChatContext.mockClear();
    render(
      <Wrapper provider="Moonshot">
        <FileSearch agent_id="agent-1" />
      </Wrapper>,
    );
    const params = mockUseFileHandlingNoChatContext.mock.calls[0][0];
    expect(params.endpointOverride).toBe('Moonshot');
    expect(params.endpointTypeOverride).toBe(EModelEndpoint.custom);
  });

  it('falls back to agents for endpointOverride when no provider', () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    mockUseFileHandlingNoChatContext.mockClear();
    render(
      <Wrapper>
        <FileSearch agent_id="agent-1" />
      </Wrapper>,
    );
    const params = mockUseFileHandlingNoChatContext.mock.calls[0][0];
    expect(params.endpointOverride).toBe(EModelEndpoint.agents);
    expect(params.endpointTypeOverride).toBe(EModelEndpoint.agents);
  });

  it('renders when provider has no specific config and agents config is enabled', () => {
    mockFileConfig = mergeFileConfig({
      endpoints: {
        [EModelEndpoint.agents]: { fileLimit: 20 },
        default: { fileLimit: 10 },
      },
    });
    render(
      <Wrapper provider="Moonshot">
        <FileSearch agent_id="agent-1" />
      </Wrapper>,
    );
    expect(screen.getByText('com_assistants_file_search')).toBeInTheDocument();
  });
});
