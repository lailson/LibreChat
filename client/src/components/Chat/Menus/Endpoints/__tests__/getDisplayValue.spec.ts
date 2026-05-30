import { EModelEndpoint } from 'librechat-data-provider';
import type { TAgentsMap, TModelSpec } from 'librechat-data-provider';
import type { Endpoint, SelectedValues } from '~/common';
import { getDisplayValue } from '../utils';

const localize = (key: string): string => key;

const agentsEndpoint = (agentNames?: Record<string, string>): Endpoint => ({
  value: EModelEndpoint.agents,
  label: 'Agents',
  hasModels: true,
  icon: null,
  agentNames,
});

const agentsMap = {
  agent_abc: { id: 'agent_abc', name: 'My Agent' },
} as unknown as TAgentsMap;

const baseArgs = {
  localize: localize as never,
  modelSpecs: [] as TModelSpec[],
};

describe('getDisplayValue — agent resolution', () => {
  it('resolves the agent name from agentsMap when the endpoint list is empty (modelSelect off)', () => {
    const selectedValues: SelectedValues = {
      endpoint: EModelEndpoint.agents,
      model: 'agent_abc',
      modelSpec: '',
    };
    const result = getDisplayValue({
      ...baseArgs,
      agentsMap,
      mappedEndpoints: [],
      selectedValues,
    });
    expect(result).toBe('My Agent');
  });

  it('prefers the endpoint agentNames entry when present (modelSelect on)', () => {
    const selectedValues: SelectedValues = {
      endpoint: EModelEndpoint.agents,
      model: 'agent_abc',
      modelSpec: '',
    };
    const result = getDisplayValue({
      ...baseArgs,
      agentsMap,
      mappedEndpoints: [agentsEndpoint({ agent_abc: 'Listed Agent' })],
      selectedValues,
    });
    expect(result).toBe('Listed Agent');
  });

  it('falls back to "Select a model" for an unknown agent with no endpoint', () => {
    const selectedValues: SelectedValues = {
      endpoint: EModelEndpoint.agents,
      model: 'agent_missing',
      modelSpec: '',
    };
    const result = getDisplayValue({
      ...baseArgs,
      agentsMap,
      mappedEndpoints: [],
      selectedValues,
    });
    expect(result).toBe('com_ui_select_model');
  });

  it('resolves the model spec label regardless of endpoint availability', () => {
    const selectedValues: SelectedValues = {
      endpoint: EModelEndpoint.agents,
      model: 'agent_abc',
      modelSpec: 'spec-1',
    };
    const result = getDisplayValue({
      ...baseArgs,
      modelSpecs: [{ name: 'spec-1', label: 'Spec One' }] as unknown as TModelSpec[],
      agentsMap,
      mappedEndpoints: [],
      selectedValues,
    });
    expect(result).toBe('Spec One');
  });
});
