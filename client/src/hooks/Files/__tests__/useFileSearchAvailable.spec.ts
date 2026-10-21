import { renderHook } from '@testing-library/react';
import { EModelEndpoint } from 'librechat-data-provider';
import useFileSearchAvailable from '../useFileSearchAvailable';

let mockStartup: { data?: { interface: Record<string, unknown> }; isError?: boolean };
let mockCapabilityOn: boolean;
let mockEndpointsLoaded: boolean;
let mockGrant: boolean;

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => mockStartup,
}));
jest.mock('~/hooks/Agents/useGetAgentsConfig', () => ({
  __esModule: true,
  default: () =>
    mockEndpointsLoaded
      ? { agentsConfig: { capabilities: [] }, endpointsConfig: {} }
      : { agentsConfig: null, endpointsConfig: undefined },
}));
jest.mock('~/hooks/Agents/useAgentCapabilities', () => ({
  __esModule: true,
  default: () => ({ fileSearchEnabled: mockCapabilityOn }),
}));
jest.mock('~/hooks/Roles/useHasAccess', () => ({ __esModule: true, default: () => mockGrant }));

const available = (agentId?: string | null, endpoint?: string) =>
  renderHook(() => useFileSearchAvailable(agentId, endpoint)).result.current;

describe('useFileSearchAvailable', () => {
  beforeEach(() => {
    mockStartup = { data: { interface: {} } };
    mockCapabilityOn = true;
    mockGrant = true;
    mockEndpointsLoaded = true;
  });

  /** No default capability list stands in while the endpoints config loads. */
  it('reports "not known yet" while the agents config is loading', () => {
    mockEndpointsLoaded = false;
    expect(available('ephemeral')).toBeUndefined();
    expect(available('agent_x')).toBeUndefined();
  });

  it.each([
    ['absent', {}, true],
    ['true', { chatFileSearch: true }, true],
    ['false', { chatFileSearch: false }, false],
  ])('in ordinary chat with the flag %s -> %s', (_label, config, expected) => {
    mockStartup = { data: { interface: config } };
    expect(available(undefined)).toBe(expected);
    expect(available('ephemeral')).toBe(expected);
  });

  it('keeps a saved agent available with the flag off', () => {
    mockStartup = { data: { interface: { chatFileSearch: false } } };
    expect(available('agent_x')).toBe(true);
  });

  /** Unknown, not "off": callers hide offers but must not change stored state on it. */
  it.each([
    ['loading', {}],
    ['failed', { isError: true }],
  ])('reports "not known yet" while the startup config is %s', (_label, state) => {
    mockStartup = state;
    expect(available('ephemeral')).toBeUndefined();
    expect(available('agent_x')).toBe(true);
  });

  it('leaves Assistants conversations outside the rule', () => {
    mockStartup = { data: { interface: { chatFileSearch: false } } };
    expect(available(undefined, EModelEndpoint.assistants)).toBe(true);
  });

  it.each([
    ['the capability', () => (mockCapabilityOn = false)],
    ['the FILE_SEARCH grant', () => (mockGrant = false)],
  ])('is unavailable without %s', (_label, withhold) => {
    withhold();
    expect(available('ephemeral')).toBe(false);
    expect(available('agent_x')).toBe(false);
  });
});
