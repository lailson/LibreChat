import React from 'react';
import { renderHook, act } from '@testing-library/react';
import { QueryKeys, dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { shouldRetryAccept, useAcceptShareOfferMutation } from '../mutations';

jest.mock('librechat-data-provider', () => {
  const actual =
    jest.requireActual<typeof import('librechat-data-provider')>('librechat-data-provider');
  return { ...actual, dataService: { ...actual.dataService } };
});

describe('share offer mutations', () => {
  afterEach(() => jest.restoreAllMocks());

  it('retries an accept only on a lost response or a 409, at most twice', () => {
    expect(shouldRetryAccept(0, new Error('network'))).toBe(true);
    expect(shouldRetryAccept(1, { status: 409 })).toBe(true);
    expect(shouldRetryAccept(2, { status: 409 })).toBe(false);
    expect(shouldRetryAccept(0, { status: 404 })).toBe(false);
    expect(shouldRetryAccept(0, { status: 500 })).toBe(false);
  });

  it('refreshes every list the accepted agent or prompt shows up in', async () => {
    jest
      .spyOn(dataService, 'acceptShareOffer')
      .mockResolvedValue({ status: 'accepted', version: 1 });
    const queryClient = new QueryClient();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useAcceptShareOfferMutation(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    });
    await act(() => result.current.mutateAsync({ offerId: 'o1', version: 0 }));
    const keys = invalidate.mock.calls.map(
      ([filters]) => (filters as unknown as { queryKey: unknown[] }).queryKey[0],
    );
    expect(keys).toEqual(
      expect.arrayContaining([
        QueryKeys.agents,
        QueryKeys.marketplaceAgents,
        QueryKeys.promptGroups,
        QueryKeys.allPromptGroups,
      ]),
    );
  });
});
