import { renderHook } from '@testing-library/react';
import { useChatFileSearchEnabled, useChatFileSearchTurnedOff } from '../useChatFileSearchAccess';

let mockStartupConfig: { interface: Record<string, unknown> } | undefined;
const mockUseGetStartupConfig = jest.fn(() => ({ data: mockStartupConfig }));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => mockUseGetStartupConfig(),
}));

jest.mock('~/hooks/Roles/useHasAccess', () => ({ __esModule: true, default: () => true }));

describe('useChatFileSearchEnabled', () => {
  beforeEach(() => {
    mockUseGetStartupConfig.mockClear();
    mockStartupConfig = { interface: {} };
  });

  it.each([
    ['loading or failed', undefined, false],
    ['loaded without the key', { interface: {} }, true],
    ['loaded and off', { interface: { chatFileSearch: false } }, false],
  ])('for an ephemeral agent with the config %s (%j) -> %s', (_label, config, enabled) => {
    mockStartupConfig = config;
    const { result } = renderHook(() => useChatFileSearchEnabled('ephemeral'));
    expect(result.current).toBe(enabled);
  });

  it('never closes a saved agent, even before the config loads', () => {
    mockStartupConfig = undefined;
    const { result } = renderHook(() => useChatFileSearchEnabled('agent_x'));
    expect(result.current).toBe(true);
  });
});

describe('useChatFileSearchTurnedOff', () => {
  it.each([
    [undefined, false],
    [{ interface: {} }, false],
    [{ interface: { chatFileSearch: false } }, true],
  ])('with config %j -> %s', (config, off) => {
    mockStartupConfig = config;
    const { result } = renderHook(() => useChatFileSearchTurnedOff());
    expect(result.current).toBe(off);
  });
});
