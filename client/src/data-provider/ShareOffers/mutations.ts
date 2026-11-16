import { useMutation, useQueryClient } from '@tanstack/react-query';
import { QueryKeys, dataService } from 'librechat-data-provider';
import type { QueryClient, UseMutationResult } from '@tanstack/react-query';
import type {
  ResourceType,
  TShareOfferDecision,
  TShareOfferVersionRef,
  TSendShareOfferRequest,
  TSendShareOfferResponse,
  TDeferShareOfferRequest,
} from 'librechat-data-provider';
import { getResponseStatus } from '~/utils/errors';

/** The stable code the share offer routes answer with, such as CONFLICT or NOT_FOUND. */
export function getShareOfferErrorCode(error: unknown): string | undefined {
  const data = (error as { response?: { data?: { error?: unknown } } } | null)?.response?.data;
  return typeof data?.error === 'string' ? data.error : undefined;
}

const ACCEPT_ATTEMPTS = 3;

/**
 * Accepting is idempotent for one version: a retry with the version the recipient saw succeeds if
 * an earlier attempt already went through. So a lost response or a 409 from a concurrent attempt
 * is retried with that same version, never a re-read one, which could carry another role.
 */
export function shouldRetryAccept(failureCount: number, error: unknown): boolean {
  const status = getResponseStatus(error);
  return failureCount < ACCEPT_ATTEMPTS - 1 && (status == null || status === 409);
}

const invalidateInbox = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ queryKey: [QueryKeys.shareOfferInbox] });

export const useAcceptShareOfferMutation = (): UseMutationResult<
  TShareOfferDecision,
  unknown,
  TShareOfferVersionRef
> => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: TShareOfferVersionRef) => dataService.acceptShareOffer(variables),
    retry: shouldRetryAccept,
    retryDelay: 500,
    onSuccess: () => {
      /** The accepted agent or prompt now appears in the recipient's lists. */
      queryClient.invalidateQueries({ queryKey: [QueryKeys.agents] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.marketplaceAgents] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.promptGroups] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.allPromptGroups] });
    },
  });
};

export const useDeclineShareOfferMutation = (): UseMutationResult<
  TShareOfferDecision,
  unknown,
  TShareOfferVersionRef
> =>
  useMutation({
    mutationFn: (variables: TShareOfferVersionRef) => dataService.declineShareOffer(variables),
  });

export const useDeferShareOfferMutation = (): UseMutationResult<
  TShareOfferDecision,
  unknown,
  TDeferShareOfferRequest
> =>
  useMutation({
    mutationFn: (variables: TDeferShareOfferRequest) => dataService.deferShareOffer(variables),
  });

/** Refreshes the inbox once the recipient is done with it, so decided offers leave the list. */
export const useInvalidateShareOfferInbox = () => {
  const queryClient = useQueryClient();
  return () => invalidateInbox(queryClient);
};

type ResourceRef = { resourceType: ResourceType; resourceId: string };

export const useSendShareOfferMutation = (): UseMutationResult<
  TSendShareOfferResponse,
  unknown,
  TSendShareOfferRequest & { permissionsResourceType: ResourceType }
> => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ permissionsResourceType: _type, ...body }) => dataService.sendShareOffer(body),
    onSettled: (_data, _error, variables) =>
      queryClient.invalidateQueries({
        queryKey: [
          QueryKeys.resourcePermissions,
          variables.permissionsResourceType,
          variables.resourceId,
        ],
      }),
  });
};

export const useRevokeShareOfferMutation = (): UseMutationResult<
  TShareOfferDecision,
  unknown,
  TShareOfferVersionRef & ResourceRef
> => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ offerId, version }) => dataService.revokeShareOffer({ offerId, version }),
    onSettled: (_data, _error, variables) =>
      queryClient.invalidateQueries({
        queryKey: [QueryKeys.resourcePermissions, variables.resourceType, variables.resourceId],
      }),
  });
};
