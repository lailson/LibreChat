/**
 * The agent editor builds its form only from GET /api/agents/:id/expanded (labschat#396). The
 * real AgentPanel and AgentSelect run here (form reset, update payload, submit); only the
 * queries and the child panels are stand-ins. The card is what GET /:id serves a VIEW-only
 * reader: saving a form built from it would write the card over the agent's configuration.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

const mockCard = {
  _id: '6650f0000000000000000001',
  id: 'agent_probe396',
  name: 'Synthetic agent',
  description: 'synthetic description',
  conversation_starters: ['hi'],
  provider: 'openAI',
  model: 'gpt-5.4-mini',
  model_parameters: {},
  tools: ['file_search', 'execute_code'],
  isPublic: false,
  version: 1,
};

const mockFull = {
  ...mockCard,
  author: 'u1',
  instructions: 'SYNTHETIC-INSTRUCTIONS',
  tools: ['file_search', 'execute_code', 'web_search', 'search_mcp_docs'],
  model_parameters: { temperature: 0.2, max_tokens: 512, maxContextTokens: 20000 },
  category: 'finance',
  end_after_tools: true,
  hide_sequential_outputs: true,
  stateful_code_sessions: true,
};

type MockExpanded = {
  data?: unknown;
  isSuccess: boolean;
  isError: boolean;
  isLoading: boolean;
  isInitialLoading: boolean;
};

const mockState: {
  canEdit: boolean;
  role: string;
  basicFailed?: boolean;
  expanded: MockExpanded;
  expandedEnabled?: boolean;
} = {
  canEdit: true,
  role: 'USER',
  expanded: { isSuccess: false, isError: false, isLoading: true, isInitialLoading: true },
};
const mockMutate = jest.fn();
const mockRefetch = jest.fn();

const mockOk = (data: unknown): MockExpanded => ({
  data,
  isSuccess: true,
  isError: false,
  isLoading: false,
  isInitialLoading: false,
});
const mockPending: MockExpanded = {
  isSuccess: false,
  isError: false,
  isLoading: true,
  isInitialLoading: true,
};
const mockFailed: MockExpanded = {
  isSuccess: false,
  isError: true,
  isLoading: false,
  isInitialLoading: false,
};
const mockIdle = {
  mutate: () => undefined,
  mutateAsync: async () => ({}),
  isLoading: false,
  reset: () => undefined,
};

jest.mock('~/data-provider', () => ({
  useGetAgentByIdQuery: () =>
    mockState.basicFailed
      ? { ...mockFailed, refetch: jest.fn() }
      : { ...mockOk(mockCard), refetch: jest.fn() },
  useGetExpandedAgentByIdQuery: (_id: string, opts: { enabled?: boolean }) => {
    mockState.expandedEnabled = opts?.enabled;
    const result = opts?.enabled
      ? mockState.expanded
      : { isSuccess: false, isError: false, isLoading: true, isInitialLoading: false };
    return { ...result, refetch: mockRefetch };
  },
  useUpdateAgentMutation: (opts: { onMutate?: (vars: unknown) => void }) => ({
    ...mockIdle,
    mutate: (vars: unknown) => {
      opts?.onMutate?.(vars);
      mockMutate(vars);
    },
  }),
  useCreateAgentMutation: () => mockIdle,
  useUploadAgentAvatarMutation: () => mockIdle,
  useListAgentsQuery: () => ({
    data: [{ id: mockCard.id, name: mockCard.name, label: mockCard.name, value: mockCard.id }],
  }),
  useGetStartupConfig: () => ({ data: {} }),
}));
jest.mock('librechat-data-provider/react-query', () => ({
  useGetModelsQuery: () => ({
    data: { openAI: ['gpt-5.4-mini'] },
    isFetchedAfterMount: true,
    isFetching: false,
    isSuccess: true,
  }),
}));
jest.mock('~/hooks/useResourcePermissions', () => ({
  // Like the real hook: with no resource id its query is disabled, which React Query v4
  // reports as loading.
  useResourcePermissions: (_type: string, resourceId: string) => ({
    hasPermission: () => !!resourceId && mockState.canEdit,
    isLoading: !resourceId,
  }),
}));
jest.mock('~/hooks', () => ({
  useSelectAgent: () => ({ onSelect: () => undefined }),
  useLocalize: () => (key: string) => key,
  useAuthContext: () => ({ user: { id: 'u1', role: mockState.role } }),
  useAgentDefaultPermissionLevel: () => 2,
}));
jest.mock('~/Providers/AgentPanelContext', () => ({
  useAgentPanelContext: () => ({
    activePanel: 'builder',
    agentsConfig: {},
    startupConfig: {},
    setActivePanel: () => undefined,
    endpointsConfig: { openAI: {} },
    setCurrentAgentId: () => undefined,
    agent_id: mockCard.id,
  }),
}));
jest.mock('@librechat/client', () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
  useToastContext: () => ({ showToast: () => undefined }),
  ControlCombobox: () => null,
}));
jest.mock('../AgentConfig', () => ({
  __esModule: true,
  default: function MockAgentConfig() {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { useFormContext, Controller } = require('react-hook-form');
    const { control } = useFormContext();
    return (
      <Controller
        name="instructions"
        control={control}
        render={({
          field,
        }: {
          field: { value?: string; onChange: () => void; ref: React.Ref<HTMLTextAreaElement> };
        }) => (
          <textarea
            aria-label="instructions"
            value={field.value ?? ''}
            onChange={field.onChange}
            ref={field.ref}
          />
        )}
      />
    );
  },
}));
jest.mock('../AgentFooter', () => ({
  __esModule: true,
  default: function MockAgentFooter() {
    const label = 'save';
    return <button type="submit">{label}</button>;
  },
}));
jest.mock('../Advanced/AdvancedPanel', () => ({ __esModule: true, default: () => null }));
jest.mock('../ModelPanel', () => ({ __esModule: true, default: () => null }));
jest.mock('../AgentPanelSkeleton', () => ({
  __esModule: true,
  default: () => <div data-testid="agent-panel-skeleton" />,
}));

import AgentPanel from '../AgentPanel';

/** Renders the panel and lets AgentSelect's 5 ms selection effect run. */
async function renderPanel() {
  render(<AgentPanel />);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

async function save() {
  fireEvent.click(screen.getByText('save'));
  await waitFor(() => expect(mockMutate).toHaveBeenCalledTimes(1));
  const vars = mockMutate.mock.calls[0][0] as { data: Record<string, unknown> };
  // What travels in the PATCH: JSON drops undefined.
  return JSON.parse(JSON.stringify(vars.data)) as Record<string, unknown>;
}

describe('AgentPanel builds the editor only from the expanded agent', () => {
  beforeEach(() => {
    mockMutate.mockClear();
    mockRefetch.mockClear();
    mockState.basicFailed = false;
  });

  it('saves the configuration it loaded from /expanded', async () => {
    Object.assign(mockState, { canEdit: true, role: 'USER', expanded: mockOk(mockFull) });

    await renderPanel();

    expect((screen.getByLabelText('instructions') as HTMLTextAreaElement).value).toBe(
      'SYNTHETIC-INSTRUCTIONS',
    );
    const wire = await save();
    expect(wire.tools).toEqual(expect.arrayContaining(mockFull.tools));
    expect(wire.model_parameters).toMatchObject({ temperature: 0.2, maxContextTokens: 20000 });
    expect(wire.category).toBe('finance');
  });

  it('offers no form and no Save while /expanded is loading', async () => {
    Object.assign(mockState, { canEdit: true, role: 'USER', expanded: mockPending });

    await renderPanel();

    expect(screen.getByTestId('agent-panel-skeleton')).toBeInTheDocument();
    expect(screen.queryByLabelText('instructions')).not.toBeInTheDocument();
    expect(screen.queryByText('save')).not.toBeInTheDocument();
  });

  it('shows the failure with a retry, and no form or Save, when /expanded fails', async () => {
    Object.assign(mockState, { canEdit: true, role: 'USER', expanded: mockFailed });

    await renderPanel();

    expect(screen.getByRole('alert')).toHaveTextContent('com_agents_load_error');
    expect(screen.queryByLabelText('instructions')).not.toBeInTheDocument();
    expect(screen.queryByText('save')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it('loads /expanded for an administrator without EDIT on the ACL', async () => {
    Object.assign(mockState, { canEdit: false, role: 'ADMIN', expanded: mockOk(mockFull) });

    await renderPanel();

    expect(mockState.expandedEnabled).toBe(true);
    expect((screen.getByLabelText('instructions') as HTMLTextAreaElement).value).toBe(
      'SYNTHETIC-INSTRUCTIONS',
    );
    const wire = await save();
    expect(wire.tools).toEqual(expect.arrayContaining(mockFull.tools));
  });

  it('offers a VIEW-only reader no form and no Save', async () => {
    Object.assign(mockState, { canEdit: false, role: 'USER', expanded: mockOk(mockFull) });

    await renderPanel();

    expect(mockState.expandedEnabled).toBe(false);
    expect(screen.getByText('com_agents_not_available')).toBeInTheDocument();
    expect(screen.queryByLabelText('instructions')).not.toBeInTheDocument();
    expect(screen.queryByText('save')).not.toBeInTheDocument();
  });

  it('leaves the panel usable when the agent itself fails to load', async () => {
    Object.assign(mockState, {
      canEdit: true,
      role: 'USER',
      basicFailed: true,
      expanded: mockPending,
    });

    await renderPanel();

    expect(screen.queryByTestId('agent-panel-skeleton')).not.toBeInTheDocument();
    expect(screen.getByText('com_agents_not_available')).toBeInTheDocument();
    expect(screen.queryByText('save')).not.toBeInTheDocument();
  });

  it('shows an administrator the failure when the agent itself fails to load', async () => {
    Object.assign(mockState, {
      canEdit: false,
      role: 'ADMIN',
      basicFailed: true,
      expanded: mockFailed,
    });

    await renderPanel();

    expect(mockState.expandedEnabled).toBe(true);
    expect(screen.queryByTestId('agent-panel-skeleton')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('com_agents_load_error');
    expect(screen.queryByText('save')).not.toBeInTheDocument();
  });
});
