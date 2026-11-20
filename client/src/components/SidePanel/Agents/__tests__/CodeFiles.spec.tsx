import React from 'react';
import { useForm, useWatch, FormProvider } from 'react-hook-form';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { EModelEndpoint, mergeFileConfig, AgentCapabilities } from 'librechat-data-provider';
import type { TEndpointsConfig } from 'librechat-data-provider';
import type { UploadLifecycleCallbacks } from '~/hooks/Files/useFileHandling';
import type { AgentForm } from '~/common';
import Files from '../Code/Files';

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
  abortUpload: jest.fn(),
  handleFileChange: (
    event: React.ChangeEvent<HTMLInputElement>,
    _toolResource?: string,
    lifecycle?: UploadLifecycleCallbacks,
  ) => mockHandleFiles(Array.from(event.target.files ?? []), lifecycle),
});

jest.mock('~/hooks/Files/useFileHandling', () => ({
  useFileHandlingNoChatContext: (...args: unknown[]) => mockUseFileHandlingNoChatContext(...args),
}));

jest.mock('~/components/Chat/Input/Files/FileRow', () => () => null);

jest.mock('@librechat/client', () => ({
  AttachmentIcon: () => <span />,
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
  /** Renders the form's code execution flag, for the tests that read it */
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
      {showFlag && <ExecuteCodeFlag control={methods.control} />}
    </FormProvider>
  );
}

function ExecuteCodeFlag({
  control,
}: {
  control: ReturnType<typeof useForm<AgentForm>>['control'];
}) {
  const enabled = useWatch({ control, name: AgentCapabilities.execute_code });
  return <output data-testid="execute-code-flag">{String(enabled === true)}</output>;
}

const selectFiles = (container: HTMLElement, files: File[]) => {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files } });
};

describe('Code/Files', () => {
  /* Turning code execution on is the agent change an upload implies, so it waits for the
   * upload to accept a file: a refused selection must leave the agent as it was. */
  it('turns code execution on once the server accepts an uploaded file', async () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    mockHandleFiles.mockClear();
    mockHandleFiles.mockResolvedValueOnce(true);
    const { container } = render(
      <Wrapper provider="Moonshot" showFlag>
        <Files agent_id="agent-1" />
      </Wrapper>,
    );
    const script = new File(['print(1)'], 'run.py', { type: 'text/x-python' });
    selectFiles(container, [script]);

    await waitFor(() => expect(mockHandleFiles).toHaveBeenCalledWith([script], expect.any(Object)));
    await Promise.resolve();
    expect(screen.getByTestId('execute-code-flag')).toHaveTextContent('false');

    const lifecycle = mockHandleFiles.mock.calls[0][1];
    act(() => lifecycle?.onSuccess?.('file-1'));
    expect(screen.getByTestId('execute-code-flag')).toHaveTextContent('true');
  });

  it('leaves code execution off when the server refuses every dispatched file', async () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    mockHandleFiles.mockClear();
    mockHandleFiles.mockResolvedValueOnce(true);
    const { container } = render(
      <Wrapper provider="Moonshot" showFlag>
        <Files agent_id="agent-1" />
      </Wrapper>,
    );
    selectFiles(container, [new File(['print(1)'], 'run.py', { type: 'text/x-python' })]);

    await waitFor(() => expect(mockHandleFiles).toHaveBeenCalled());
    const lifecycle = mockHandleFiles.mock.calls[0][1];
    act(() => lifecycle?.onError?.('file-1'));
    expect(screen.getByTestId('execute-code-flag')).toHaveTextContent('false');
  });

  /* The form is shared across agents: an upload that finishes after the builder switched to
   * another agent must not turn code execution on, or mark dirty, the agent now on screen. */
  it('ignores a success that arrives after the builder switched to another agent', async () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    mockHandleFiles.mockClear();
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
        <Files agent_id={agentId} />
      </Wrapper>
    );
    const { container, rerender } = render(tree('agent-A'));
    selectFiles(container, [new File(['print(1)'], 'run.py', { type: 'text/x-python' })]);
    await waitFor(() => expect(mockHandleFiles).toHaveBeenCalled());
    const lifecycleA = mockHandleFiles.mock.calls[0][1];

    act(() => methods?.reset({ id: 'agent-B', provider: 'Moonshot' as AgentForm['provider'] }));
    rerender(tree('agent-B'));
    act(() => lifecycleA?.onSuccess?.('file-a'));

    expect(screen.getByTestId('execute-code-flag')).toHaveTextContent('false');
    expect(methods?.formState.dirtyFields[AgentCapabilities.execute_code]).toBeUndefined();
  });

  it('leaves code execution off when the whole selection is refused', async () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    mockHandleFiles.mockResolvedValueOnce(false);
    const { container } = render(
      <Wrapper provider="Moonshot" showFlag>
        <Files agent_id="agent-1" />
      </Wrapper>,
    );
    selectFiles(container, [new File(['bin'], 'clip.mp4', { type: 'video/mp4' })]);

    await waitFor(() => expect(mockHandleFiles).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.getByTestId('execute-code-flag')).toHaveTextContent('false');
  });

  /* The handler runs from an input event, where nothing awaits it: a failure has to be
   * caught there or it surfaces as an unhandled rejection. */
  it('logs a failed selection and leaves code execution off', async () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('processing failed');
    mockHandleFiles.mockRejectedValueOnce(failure);
    const { container } = render(
      <Wrapper provider="Moonshot" showFlag>
        <Files agent_id="agent-1" />
      </Wrapper>,
    );
    selectFiles(container, [new File(['pdf'], 'doc.pdf', { type: 'application/pdf' })]);

    await waitFor(() => expect(consoleError).toHaveBeenCalledWith(expect.any(String), failure));
    expect(screen.getByTestId('execute-code-flag')).toHaveTextContent('false');
    consoleError.mockRestore();
  });

  it('renders upload UI when file uploads are not disabled', () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    render(
      <Wrapper provider="Moonshot">
        <Files agent_id="agent-1" />
      </Wrapper>,
    );
    expect(screen.getByText('com_agents_run_code_files')).toBeInTheDocument();
  });

  it('returns null when file config is disabled for provider', () => {
    mockFileConfig = mergeFileConfig({
      endpoints: { Moonshot: { disabled: true }, default: { fileLimit: 10 } },
    });
    const { container } = render(
      <Wrapper provider="Moonshot">
        <Files agent_id="agent-1" />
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
        <Files agent_id="agent-1" />
      </Wrapper>,
    );
    expect(container.innerHTML).toBe('');
  });

  it('passes provider as endpointOverride and resolved type as endpointTypeOverride', () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    mockUseFileHandlingNoChatContext.mockClear();
    render(
      <Wrapper provider="Moonshot">
        <Files agent_id="agent-1" />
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
        <Files agent_id="agent-1" />
      </Wrapper>,
    );
    const params = mockUseFileHandlingNoChatContext.mock.calls[0][0];
    expect(params.endpointOverride).toBe(EModelEndpoint.agents);
    expect(params.endpointTypeOverride).toBe(EModelEndpoint.agents);
  });

  it('falls back to agents for endpointOverride when provider is empty string', () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    mockUseFileHandlingNoChatContext.mockClear();
    render(
      <Wrapper provider="">
        <Files agent_id="agent-1" />
      </Wrapper>,
    );
    const params = mockUseFileHandlingNoChatContext.mock.calls[0][0];
    expect(params.endpointOverride).toBe(EModelEndpoint.agents);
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
        <Files agent_id="agent-1" />
      </Wrapper>,
    );
    expect(screen.getByText('com_agents_run_code_files')).toBeInTheDocument();
  });
});
