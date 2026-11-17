import { QueryKeys, dataService } from 'librechat-data-provider';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { UseInfiniteQueryResult } from '@tanstack/react-query';
import type { TShareOfferInbox } from 'librechat-data-provider';

/** The offers the current user received and has not decided, newest first, 50 per page. */
export const useShareOfferInboxQuery = (
  enabled: boolean,
): UseInfiniteQueryResult<TShareOfferInbox> =>
  useInfiniteQuery<TShareOfferInbox>({
    queryKey: [QueryKeys.shareOfferInbox],
    queryFn: ({ pageParam, signal }) =>
      dataService.getShareOfferInbox(typeof pageParam === 'string' ? pageParam : undefined, signal),
    getNextPageParam: (lastPage) => lastPage?.nextCursor ?? undefined,
    enabled,
    refetchOnWindowFocus: false,
  });
