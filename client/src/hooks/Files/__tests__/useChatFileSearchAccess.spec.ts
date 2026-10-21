import { renderHook } from '@testing-library/react';
import type { Query } from '@tanstack/react-query';
import { useChatFileSearchEnabled, useChatFileSearchTurnedOff } from '../useChatFileSearchAccess';

let mockStartupConfig: { interface: Record<string, unknown> } | undefined;
const mockUseGetStartupConfig = jest.fn((_options?: unknown) => ({ data: mockStartupConfig }));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: (options?: unknown) => mockUseGetStartupConfig(options),
}));

jest.mock('~/hooks/Roles/useHasAccess', () => ({ __esModule: true, default: () => true }));

const queryIn = (status: 'error' | 'success' | 'loading') =>
  ({ state: { status } }) as unknown as Query;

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

  /** The startup config never refetches on its own; without this a failed load would
   *  keep chat file search closed for the whole session. */
  it('retries a failed startup config on mount, and only a failed one', () => {
    renderHook(() => useChatFileSearchEnabled('ephemeral'));

    const [options] = mockUseGetStartupConfig.mock.calls[0] as [
      { refetchOnMount?: (query: Query) => boolean },
    ];
    expect(options?.refetchOnMount?.(queryIn('error'))).toBe(true);
    expect(options?.refetchOnMount?.(queryIn('success'))).toBe(false);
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
