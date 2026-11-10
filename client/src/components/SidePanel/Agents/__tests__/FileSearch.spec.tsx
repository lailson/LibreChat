import React from 'react';
import { useForm, useWatch, FormProvider } from 'react-hook-form';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { EModelEndpoint, mergeFileConfig, AgentCapabilities } from 'librechat-data-provider';
import type { TEndpointsConfig } from 'librechat-data-provider';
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

const mockHandleFiles = jest.fn(async (_files: File[]) => true);
const mockUseFileHandlingNoChatContext = jest.fn().mockReturnValue({
  handleFileChange: (event: React.ChangeEvent<HTMLInputElement>) =>
    mockHandleFiles(Array.from(event.target.files ?? [])),
});

jest.mock('~/hooks/Files/useFileHandling', () => ({
  useFileHandlingNoChatContext: (...args: unknown[]) => mockUseFileHandlingNoChatContext(...args),
}));

jest.mock('~/hooks/Files/useSharePointFileHandling', () => ({
  useSharePointFileHandlingNoChatContext: () => ({
    handleSharePointFiles: jest.fn(),
    isProcessing: false,
    downloadProgress: 0,
  }),
}));

jest.mock('~/components/SharePoint', () => ({
  SharePointPickerDialog: () => null,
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

function Wrapper({
  provider,
  showFlag = false,
  children,
}: {
  provider?: string;
  /** Renders the form's file search flag, for the tests that read it */
  showFlag?: boolean;
  children: React.ReactNode;
}) {
  const methods = useForm<AgentForm>({
    defaultValues: { provider: provider as AgentForm['provider'] },
  });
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
  /* Turning file search on is the agent change an upload implies, so it waits for the
   * upload to accept a file: a refused selection must leave the agent as it was. */
  it('turns file search on once the selection has an accepted file', async () => {
    mockFileConfig = mergeFileConfig({ endpoints: { default: { fileLimit: 10 } } });
    mockHandleFiles.mockResolvedValueOnce(true);
    const { container } = render(
      <Wrapper provider="Moonshot" showFlag>
        <FileSearch agent_id="agent-1" />
      </Wrapper>,
    );
    const pdf = new File(['pdf'], 'doc.pdf', { type: 'application/pdf' });
    selectFiles(container, [pdf]);

    expect(mockHandleFiles).toHaveBeenCalledWith([pdf]);
    await waitFor(() => expect(screen.getByTestId('file-search-flag')).toHaveTextContent('true'));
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
