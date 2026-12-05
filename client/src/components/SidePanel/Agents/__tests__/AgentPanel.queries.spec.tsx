/**
 * The agent editor over a real QueryClient (labschat#396). AgentPanel, AgentSelect,
 * useEditableAgent, useResourcePermissions and the agent queries and mutations are the real
 * ones. The stand-ins are the transport (dataService), the child panels, the selector's
 * combobox (its buttons call AgentSelect's real `onSelect`) and the effective-permissions hook
 * of librechat-data-provider, replaced by a `useQuery` with the same options. These are
 * sequences of queries and effects (failure, retry, permission changes, agent switches) that
 * stand-in hooks cannot reproduce.
 */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const A = 'agent_A';
const A_DB = '6650f00000000000000000a1';
const B = 'agent_B';
const B_DB = '6650f00000000000000000b2';

const FULL_A = {
  _id: A_DB,
  id: A,
  name: 'Agent A',
  description: 'synthetic',
  author: 'u1',
  provider: 'openAI',
  model: 'gpt-5.4-mini',
  instructions: 'INSTRUCTIONS-A',
  tools: ['file_search', 'execute_code', 'web_search', 'lookup_mcp_srvA'],
  model_parameters: { temperature: 0.2, maxContextTokens: 20000 },
  category: 'finance',
  isPublic: false,
  version: 3,
};
/** What GET /:id serves a VIEW-only reader. */
const CARD_A = {
  _id: A_DB,
  id: A,
  name: 'Agent A',
  description: 'synthetic',
  provider: 'openAI',
  model: 'gpt-5.4-mini',
  tools: ['file_search', 'execute_code'],
  model_parameters: { maxContextTokens: 20000 },
  isPublic: false,
  version: 3,
};
const FULL_B = { ...FULL_A, _id: B_DB, id: B, name: 'Agent B', instructions: 'INSTRUCTIONS-B' };

type Handler = () => unknown;
const mockNet: {
  calls: string[];
  handlers: Record<string, Handler>;
  writes: { op: string; vars: { agent_id?: string; data: Record<string, unknown> } }[];
} = { calls: [], handlers: {}, writes: [] };

function mockRequest(key: string): Promise<unknown> {
  mockNet.calls.push(key);
  const handler = mockNet.handlers[key];
  if (!handler) {
    return Promise.reject(Object.assign(new Error(`no handler: ${key}`), { status: 404 }));
  }
  try {
    return Promise.resolve(handler());
  } catch (error) {
    return Promise.reject(error);
  }
}

const mockCtx: { agent_id?: string; role: string; listeners: Set<() => void> } = {
  agent_id: undefined,
  role: 'USER',
  listeners: new Set(),
};
const mockSelectAgent = jest.fn();
const mockList = [A, B].map((id) => ({ id, name: id, label: id, value: id }));
const mockIdle = {
  mutate: () => undefined,
  mutateAsync: async () => ({}),
  isLoading: false,
  reset: () => undefined,
};

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      getAgentById: ({ agent_id }: { agent_id: string }) => mockRequest(`basic:${agent_id}`),
      getExpandedAgentById: ({ agent_id }: { agent_id: string }) => mockRequest(`exp:${agent_id}`),
      updateAgent: (vars: { agent_id: string; data: Record<string, unknown> }) => {
        mockNet.writes.push({ op: 'PATCH', vars: JSON.parse(JSON.stringify(vars)) });
        return mockRequest(`patch:${vars.agent_id}`);
      },
      createAgent: (vars: { data: Record<string, unknown> }) => {
        mockNet.writes.push({ op: 'POST', vars: JSON.parse(JSON.stringify(vars)) });
        return mockRequest('create');
      },
    },
  };
});
jest.mock('librechat-data-provider/react-query', () => {
  const { useQuery } = jest.requireActual('@tanstack/react-query');
  return {
    hasPermissions: (bits: number, required: number) => (bits & required) === required,
    useGetModelsQuery: () => ({
      data: { openAI: ['gpt-5.4-mini'] },
      isFetchedAfterMount: true,
      isFetching: false,
      isSuccess: true,
    }),
    // The options of the real hook (packages/data-provider/src/react-query/react-query-service.ts).
    useGetEffectivePermissionsQuery: (resourceType: string, resourceId: string) =>
      useQuery({
        queryKey: ['effectivePermissions', resourceType, resourceId],
        queryFn: () => mockRequest(`perm:${resourceId}`),
        enabled: !!resourceType && !!resourceId,
        refetchOnWindowFocus: false,
        staleTime: 30000,
      }),
  };
});
jest.mock('~/data-provider', () => ({
  ...jest.requireActual('~/data-provider'),
  __esModule: true,
  useListAgentsQuery: () => ({ data: mockList }),
  useGetStartupConfig: () => ({ data: {} }),
  useUploadAgentAvatarMutation: () => mockIdle,
}));
jest.mock('~/hooks', () => ({
  useSelectAgent: () => ({ onSelect: mockSelectAgent }),
  useLocalize: () => (key: string) => key,
  useAuthContext: () => ({ user: { id: 'u1', role: mockCtx.role } }),
  useAgentDefaultPermissionLevel: () => 2,
}));
jest.mock('~/Providers/AgentPanelContext', () => ({
  useAgentPanelContext: function useMockAgentPanelContext() {
    const { useReducer, useEffect } = jest.requireActual('react');
    const [, force] = useReducer((x: number) => x + 1, 0);
    useEffect(() => {
      mockCtx.listeners.add(force);
      return () => {
        mockCtx.listeners.delete(force);
      };
    }, []);
    return {
      activePanel: 'builder',
      agentsConfig: {},
      startupConfig: {},
      setActivePanel: () => undefined,
      endpointsConfig: { openAI: {} },
      setCurrentAgentId: (id: string | undefined) => {
        mockCtx.agent_id = id;
        mockCtx.listeners.forEach((listener) => listener());
      },
      agent_id: mockCtx.agent_id,
    };
  },
}));
jest.mock('@librechat/client', () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
  useToastContext: () => ({ showToast: () => undefined }),
  /** The real selector calls `setValue(id)`, AgentSelect's `onSelect`, when the user picks. */
  ControlCombobox: ({
    setValue,
    items,
  }: {
    setValue: (id: string) => void;
    items: { value: string; label: string }[];
  }) => (
    <div>
      {(items ?? []).map((item) => (
        <button type="button" key={item.value} onClick={() => setValue(item.value)}>
          {`pick ${item.value}`}
        </button>
      ))}
    </div>
  ),
}));
jest.mock('../AgentConfig', () => ({
  __esModule: true,
  default: function MockAgentConfig() {
    const { useFormContext, Controller } = jest.requireActual('react-hook-form');
    const { control } = useFormContext();
    const field = (name: string) => (
      <Controller
        name={name}
        control={control}
        render={({
          field: f,
        }: {
          field: { value?: string; onChange: () => void; ref: React.Ref<HTMLTextAreaElement> };
        }) => (
          <textarea aria-label={name} value={f.value ?? ''} onChange={f.onChange} ref={f.ref} />
        )}
      />
    );
    return (
      <>
        {field('name')}
        {field('instructions')}
      </>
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

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
const fail = (status: number) => () => {
  throw httpError(status);
};
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Short act() rounds, so each render can start the next query and run its effects. */
async function settle(rounds = 15) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
}

const calls = (key: string) => mockNet.calls.filter((call) => call === key).length;
const fieldValue = (name: string) =>
  (screen.queryByLabelText(name) as HTMLTextAreaElement | null)?.value ?? null;
const view = () => ({
  skeleton: !!screen.queryByTestId('agent-panel-skeleton'),
  failure: !!screen.queryByRole('alert'),
  unavailable: !!screen.queryByText('com_agents_not_available'),
  save: !!screen.queryByText('save'),
  name: fieldValue('name'),
  instructions: fieldValue('instructions'),
});

let client: QueryClient;
let container: HTMLElement;
let unmount: () => void;
/** Opens the panel; `reuseClient` reopens it over the queries already cached. */
function mount(agentId: string | undefined, role = 'USER', reuseClient = false) {
  mockCtx.agent_id = agentId;
  mockCtx.role = role;
  if (!reuseClient) {
    client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  }
  ({ container, unmount } = render(
    <QueryClientProvider client={client}>
      <AgentPanel />
    </QueryClientProvider>,
  ));
}
const pick = (id: string) =>
  act(async () => {
    fireEvent.click(screen.getByText(`pick ${id}`));
  });
const refetchExpanded = (id: string) =>
  act(async () => {
    await client.invalidateQueries(['agent', id, 'expanded']);
  });
const switchTo = (id: string | undefined) =>
  act(async () => {
    mockCtx.agent_id = id;
    mockCtx.listeners.forEach((listener) => listener());
  });

/** Types at the end of the displayed instructions and saves; returns the PATCH sent. */
async function appendAndSave(text: string) {
  const box = screen.getByLabelText('instructions') as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: `${box.value}${text}` } });
  const before = mockNet.writes.length;
  fireEvent.click(screen.getByText('save'));
  await settle();
  return mockNet.writes.slice(before);
}

/** A's reads: GET /:id serves `basic`, the ACL gives `bits`, /expanded the full agent. */
function serveB(bits: number) {
  mockNet.handlers[`basic:${B}`] = () => FULL_B;
  mockNet.handlers[`perm:${B_DB}`] = () => ({ permissionBits: bits });
  mockNet.handlers[`exp:${B}`] = () => FULL_B;
  mockNet.handlers[`patch:${B}`] = () => FULL_B;
}

function serveA(bits: number, basic: unknown = FULL_A) {
  mockNet.handlers[`basic:${A}`] = () => basic;
  mockNet.handlers[`perm:${A_DB}`] = () => ({ permissionBits: bits });
  mockNet.handlers[`exp:${A}`] = () => FULL_A;
  mockNet.handlers[`patch:${A}`] = () => FULL_A;
}

describe('AgentPanel with real queries', () => {
  beforeEach(() => {
    mockNet.calls = [];
    mockNet.handlers = {};
    mockNet.writes = [];
    mockSelectAgent.mockClear();
    localStorage.clear();
  });

  describe('fills the editor from /expanded after a failure and a retry', () => {
    it.each([
      ['an administrator without an ACL entry', 'ADMIN', 0, FULL_A],
      ['the owner, GET /:id serving the full agent', 'USER', 15, FULL_A],
      ['the owner, GET /:id serving the card', 'USER', 15, CARD_A],
    ])('for %s', async (_name, role, bits, basic) => {
      serveA(bits, basic);
      mockNet.handlers[`exp:${A}`] = fail(500);
      mount(A, role);
      await settle();
      expect(view()).toMatchObject({ failure: true, save: false, instructions: null });

      mockNet.handlers[`exp:${A}`] = () => FULL_A;
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
      await settle();

      expect(view()).toMatchObject({
        failure: false,
        save: true,
        name: FULL_A.name,
        instructions: FULL_A.instructions,
      });
      const writes = await appendAndSave(' +edit');
      expect(writes).toHaveLength(1);
      expect(writes[0].vars.data.instructions).toBe(`${FULL_A.instructions} +edit`);
      expect(writes[0].vars.data.name).toBe(FULL_A.name);
    });
  });

  it('fills the editor from /expanded when a VIEW reader is promoted to EDIT', async () => {
    serveA(1, CARD_A);
    mount(A);
    await settle();
    expect(view()).toMatchObject({ unavailable: true, save: false, instructions: null });
    expect(calls(`exp:${A}`)).toBe(0);

    mockNet.handlers[`perm:${A_DB}`] = () => ({ permissionBits: 15 });
    await act(async () => {
      await client.invalidateQueries(['effectivePermissions']);
    });
    await settle();

    expect(view()).toMatchObject({
      save: true,
      name: FULL_A.name,
      instructions: FULL_A.instructions,
    });
    const writes = await appendAndSave(' +edit');
    expect(writes[0].vars.data.instructions).toBe(`${FULL_A.instructions} +edit`);
  });

  it('starts the next agent from its own /expanded, not from the previous edits', async () => {
    serveA(15);
    mockNet.handlers[`basic:${B}`] = () => FULL_B;
    mockNet.handlers[`perm:${B_DB}`] = () => ({ permissionBits: 15 });
    mockNet.handlers[`exp:${B}`] = () => FULL_B;
    mockNet.handlers[`patch:${B}`] = () => FULL_B;
    mount(A);
    await settle();
    fireEvent.change(screen.getByLabelText('instructions'), { target: { value: 'EDITED-IN-A' } });

    await switchTo(B);
    await settle();

    expect(view()).toMatchObject({ save: true, name: 'Agent B', instructions: 'INSTRUCTIONS-B' });
    const writes = await appendAndSave(' +edit');
    expect(writes[0].vars.agent_id).toBe(B);
    expect(writes[0].vars.data.instructions).toBe('INSTRUCTIONS-B +edit');
  });

  it("does not carry one agent's unsaved edits into the next agent's editor", async () => {
    serveA(0);
    mockNet.handlers[`basic:${B}`] = () => FULL_B;
    mockNet.handlers[`perm:${B_DB}`] = () => ({ permissionBits: 0 });
    mockNet.handlers[`exp:${B}`] = fail(500);
    mockNet.handlers[`patch:${B}`] = () => FULL_B;
    mount(A, 'ADMIN');
    await settle();
    fireEvent.change(screen.getByLabelText('instructions'), { target: { value: 'EDITED-IN-A' } });

    await switchTo(B);
    await settle();
    expect(view()).toMatchObject({ failure: true, save: false });
    mockNet.handlers[`exp:${B}`] = () => FULL_B;
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
    await settle();

    expect(view()).toMatchObject({ save: true, name: 'Agent B', instructions: 'INSTRUCTIONS-B' });
    const writes = await appendAndSave(' +edit');
    expect(writes[0].vars.agent_id).toBe(B);
    expect(writes[0].vars.data.instructions).toBe('INSTRUCTIONS-B +edit');
  });

  describe('retry policy of /expanded', () => {
    it('tries a server failure three times, then shows it', async () => {
      serveA(15);
      mockNet.handlers[`exp:${A}`] = fail(500);
      mount(A);
      await settle(30);
      expect(calls(`exp:${A}`)).toBe(3);
      expect(view()).toMatchObject({ failure: true, save: false });
    });

    it.each([403, 404])('tries a %s once and reports the agent as unavailable', async (status) => {
      serveA(15);
      mockNet.handlers[`exp:${A}`] = fail(status);
      mount(A);
      await settle(30);
      expect(calls(`exp:${A}`)).toBe(1);
      expect(view()).toMatchObject({ unavailable: true, failure: false, save: false });
    });
  });

  it('shows an administrator refused /expanded that the agent is unavailable', async () => {
    serveA(0);
    mockNet.handlers[`exp:${A}`] = fail(403);
    mount(A, 'ADMIN');
    await settle();
    expect(view()).toMatchObject({ unavailable: true, failure: false, save: false });
    expect(screen.queryByRole('button', { name: 'com_ui_retry' })).not.toBeInTheDocument();
  });

  it('requests /expanded once for an administrator whose permissions answer late', async () => {
    serveA(0);
    const permissions = deferred();
    mockNet.handlers[`perm:${A_DB}`] = () => permissions.promise;
    mount(A, 'ADMIN');
    await settle();
    await act(async () => permissions.resolve({ permissionBits: 0 }));
    await settle();
    expect(calls(`exp:${A}`)).toBe(1);
    expect(view()).toMatchObject({ save: true, instructions: FULL_A.instructions });
  });

  it('does not leave the panel on the skeleton when GET /:id fails', async () => {
    mockNet.handlers[`basic:${A}`] = fail(404);
    mount(A);
    await settle();
    expect(view()).toMatchObject({ skeleton: false, unavailable: true, save: false });
  });

  it('ignores a submit while the editor is hidden', async () => {
    serveA(15, FULL_A);
    mockNet.handlers[`exp:${A}`] = () => new Promise(() => undefined);
    mount(A);
    await settle();
    expect(view()).toMatchObject({ save: false, instructions: null });

    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    await settle();
    expect(mockNet.writes).toHaveLength(0);
  });

  it('selects the agent the panel shows, even when its /expanded was refused', async () => {
    serveA(0);
    mockNet.handlers[`basic:${B}`] = () => FULL_B;
    mockNet.handlers[`perm:${B_DB}`] = () => ({ permissionBits: 0 });
    mockNet.handlers[`exp:${B}`] = fail(403);
    mount(A, 'ADMIN');
    await settle();
    expect(view()).toMatchObject({ save: true, instructions: FULL_A.instructions });

    await switchTo(B);
    await settle();
    expect(view()).toMatchObject({ unavailable: true, save: false });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_select_agent' }));
    expect(mockSelectAgent).toHaveBeenCalledWith(B);
  });

  describe('a refused /expanded closes the editor, even over cached data', () => {
    it.each([
      ['an administrator', 403, 'ADMIN', 0],
      ['an administrator', 404, 'ADMIN', 0],
      ['the owner', 403, 'USER', 15],
      ['the owner', 404, 'USER', 15],
    ])('for %s answered %s after a successful load', async (_name, status, role, bits) => {
      serveA(bits as number);
      mount(A, role as string);
      await settle();
      expect(view()).toMatchObject({ save: true, instructions: FULL_A.instructions });

      mockNet.handlers[`exp:${A}`] = fail(status as number);
      await refetchExpanded(A);
      await settle();

      expect(view()).toMatchObject({ unavailable: true, failure: false, save: false });
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await settle();
      expect(mockNet.writes).toHaveLength(0);

      // Access restored: the editor reopens from the new response.
      mockNet.handlers[`exp:${A}`] = () => ({ ...FULL_A, instructions: 'INSTRUCTIONS-A2' });
      await refetchExpanded(A);
      await settle();
      expect(view()).toMatchObject({ save: true, instructions: 'INSTRUCTIONS-A2' });
    });
  });

  describe('a server failure over cached data', () => {
    it('keeps the open editor and its edits while a refresh fails', async () => {
      serveA(15);
      mount(A);
      await settle();
      fireEvent.change(screen.getByLabelText('instructions'), { target: { value: 'EDITED' } });

      mockNet.handlers[`exp:${A}`] = fail(500);
      await refetchExpanded(A);
      await settle(30);

      expect(view()).toMatchObject({ failure: false, save: true, instructions: 'EDITED' });
    });

    it('offers a retry when the panel reopens on it, then opens the editor', async () => {
      serveA(15);
      mount(A);
      await settle();
      mockNet.handlers[`exp:${A}`] = fail(500);
      await refetchExpanded(A);
      await settle(30);
      unmount();

      mount(A, 'USER', true);
      await settle();
      expect(view()).toMatchObject({ skeleton: false, failure: true, save: false });

      mockNet.handlers[`exp:${A}`] = () => FULL_A;
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
      await settle();
      expect(view()).toMatchObject({
        failure: false,
        save: true,
        instructions: FULL_A.instructions,
      });
    });

    it('treats a failure without a status (offline) as retryable', async () => {
      serveA(15);
      mockNet.handlers[`exp:${A}`] = () => {
        throw new TypeError('Failed to fetch');
      };
      mount(A);
      await settle(30);
      expect(calls(`exp:${A}`)).toBe(3);
      expect(view()).toMatchObject({ failure: true, unavailable: false, save: false });
    });
  });

  describe('a draft of a new agent stays out of the previous agent', () => {
    it.each([
      ['the owner, through the selector', 'USER', 15, 'selector'],
      ['an administrator, through the selector', 'ADMIN', 0, 'selector'],
      ['the owner, through the conversation', 'USER', 15, 'external'],
    ])('for %s', async (_name, role, bits, via) => {
      serveA(bits as number);
      mount(A, role as string);
      await settle();
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_create_new_agent' }));
      await settle();
      fireEvent.change(screen.getByLabelText('name'), { target: { value: 'DRAFT-NAME' } });
      fireEvent.change(screen.getByLabelText('instructions'), { target: { value: 'DRAFT' } });

      await (via === 'selector' ? pick(A) : switchTo(A));
      await settle();

      expect(view()).toMatchObject({
        save: true,
        name: FULL_A.name,
        instructions: FULL_A.instructions,
      });
      const writes = await appendAndSave(' +edit');
      expect(writes.map((write) => write.op)).toEqual(['PATCH']);
      expect(writes[0].vars.data).toMatchObject({
        name: FULL_A.name,
        instructions: `${FULL_A.instructions} +edit`,
      });
    });
  });

  describe('switching agents and coming back', () => {
    it("opens A's editor from A, not from B's card, while B's /expanded is pending", async () => {
      serveA(15);
      serveB(15);
      mockNet.handlers[`exp:${B}`] = () => new Promise(() => undefined);
      mount(A);
      await settle();

      await switchTo(B);
      await settle();
      await switchTo(A);
      await settle();

      expect(view()).toMatchObject({
        save: true,
        name: FULL_A.name,
        instructions: FULL_A.instructions,
      });
      const writes = await appendAndSave(' +edit');
      expect(writes[0].vars.agent_id).toBe(A);
      expect(writes[0].vars.data.instructions).toBe(`${FULL_A.instructions} +edit`);
    });

    it("keeps A's unsaved edit when coming back before B's GET /:id answers", async () => {
      serveA(15);
      mockNet.handlers[`basic:${B}`] = () => new Promise(() => undefined);
      mount(A);
      await settle();
      fireEvent.change(screen.getByLabelText('instructions'), { target: { value: 'EDITED-IN-A' } });

      await switchTo(B);
      await settle();
      await switchTo(A);
      await settle();

      expect(view()).toMatchObject({ save: true, instructions: 'EDITED-IN-A' });
    });

    it.each([
      ['once B has been read', 'external'],
      ['through the selector', 'selector'],
    ])("discards A's unsaved edit when switching to B and back %s", async (_name, via) => {
      serveA(15);
      serveB(15);
      mockNet.handlers[`exp:${B}`] = () => new Promise(() => undefined);
      mount(A);
      await settle();
      fireEvent.change(screen.getByLabelText('instructions'), { target: { value: 'EDITED-IN-A' } });

      await (via === 'selector' ? pick(B) : switchTo(B));
      await settle();
      await (via === 'selector' ? pick(A) : switchTo(A));
      await settle();

      expect(view()).toMatchObject({ save: true, instructions: FULL_A.instructions });
    });
  });

  it('keeps the saved values in the editor after a PATCH, and saves the next edit on top', async () => {
    serveA(15);
    let version = FULL_A.version;
    mockNet.handlers[`patch:${A}`] = () => {
      const { data } = mockNet.writes[mockNet.writes.length - 1].vars;
      version += 1;
      return { ...FULL_A, instructions: data.instructions, version };
    };
    mount(A);
    await settle();

    await appendAndSave(' +first');
    expect(view()).toMatchObject({ save: true, instructions: `${FULL_A.instructions} +first` });

    const writes = await appendAndSave(' +second');
    expect(writes[0].vars.data.instructions).toBe(`${FULL_A.instructions} +first +second`);
    expect(writes[0].vars.data.tools).toEqual(expect.arrayContaining(FULL_A.tools));
  });
});
