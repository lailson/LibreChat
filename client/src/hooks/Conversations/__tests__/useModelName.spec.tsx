import { renderHook } from '@testing-library/react';
import type { Endpoint } from '~/common';
import useModelName from '../useModelName';

type AtomKey = 'spec' | 'model' | 'endpoint' | 'agent_id' | 'assistant_id';

const mockAtomValues: Record<AtomKey, string | null> = {
  spec: null,
  model: null,
  endpoint: null,
  agent_id: null,
  assistant_id: null,
};

let mockMappedEndpoints: Endpoint[] = [];
let mockModelSpecsList: Array<{ name: string; label?: string }> = [];

jest.mock('recoil', () => ({
  useRecoilValue: (atom: { __atom: AtomKey }) => mockAtomValues[atom.__atom],
}));

jest.mock('~/store', () => ({
  __esModule: true,
  default: {
    conversationSpecByIndex: () => ({ __atom: 'spec' }),
    conversationModelByIndex: () => ({ __atom: 'model' }),
    conversationEndpointByIndex: () => ({ __atom: 'endpoint' }),
    conversationAgentIdByIndex: () => ({ __atom: 'agent_id' }),
    conversationAssistantIdByIndex: () => ({ __atom: 'assistant_id' }),
  },
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { modelSpecs: { list: mockModelSpecsList } } }),
  useGetEndpointsQuery: () => ({ data: {} }),
  useListAgentsQuery: () => ({ data: null }),
}));

jest.mock('~/Providers', () => ({
  useAgentsMapContext: () => ({}),
  useAssistantsMapContext: () => ({}),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useEndpoints: () => ({ mappedEndpoints: mockMappedEndpoints }),
  useAgentDefaultPermissionLevel: () => 0,
}));

const setAtoms = (values: Partial<Record<AtomKey, string | null>>) => {
  Object.assign(
    mockAtomValues,
    { spec: null, model: null, endpoint: null, agent_id: null, assistant_id: null },
    values,
  );
};

describe('useModelName', () => {
  beforeEach(() => {
    setAtoms({});
    mockMappedEndpoints = [];
    mockModelSpecsList = [];
  });

  it('shows the modelSpec label, matching the selector', () => {
    setAtoms({ endpoint: 'anthropic', model: 'claude-sonnet-4-5', spec: 'claude-spec' });
    mockModelSpecsList = [{ name: 'claude-spec', label: 'Claude Sonnet 4.5' }];
    const { result } = renderHook(() => useModelName());
    expect(result.current).toBe('Claude Sonnet 4.5');
  });

  it('shows the raw model id for a plain endpoint (same as the selector)', () => {
    setAtoms({ endpoint: 'openAI', model: 'gpt-4o' });
    mockMappedEndpoints = [{ value: 'openAI', label: 'OpenAI', hasModels: true, icon: null }];
    const { result } = renderHook(() => useModelName());
    expect(result.current).toBe('gpt-4o');
  });

  it('resolves a marketplace agent to its name via agentNames', () => {
    setAtoms({ endpoint: 'agents', agent_id: 'agent_x' });
    mockMappedEndpoints = [
      {
        value: 'agents',
        label: 'Agents',
        hasModels: true,
        icon: null,
        agentNames: { agent_x: 'Marketplace Bot' },
      },
    ];
    const { result } = renderHook(() => useModelName());
    expect(result.current).toBe('Marketplace Bot');
  });

  it('returns empty (hides the label) when the selector reads "Select a model"', () => {
    setAtoms({});
    const { result } = renderHook(() => useModelName());
    expect(result.current).toBe('');
  });
});
