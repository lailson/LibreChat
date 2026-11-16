import { AccessRoleIds, ResourceType } from 'librechat-data-provider';
import type { TPrincipal, TShareOfferResourceType } from 'librechat-data-provider';
import {
  useGetStartupConfig,
  getShareOfferErrorCode,
  useSendShareOfferMutation,
  useRevokeShareOfferMutation,
} from '~/data-provider';

/** Resources shared by consent while share offers are on; a remote agent is its agent's offer. */
const OFFER_TYPES: Partial<Record<ResourceType, TShareOfferResourceType>> = {
  [ResourceType.AGENT]: 'agent',
  [ResourceType.REMOTE_AGENT]: 'agent',
  [ResourceType.PROMPTGROUP]: 'promptGroup',
};

/**
 * A remote agent is shared through its agent's offer, whose role must be an agent role; the
 * accepted offer grants the same access on the agent and on its remote endpoint.
 */
const OFFER_ROLE: Partial<Record<AccessRoleIds, AccessRoleIds>> = {
  [AccessRoleIds.REMOTE_AGENT_VIEWER]: AccessRoleIds.AGENT_VIEWER,
  [AccessRoleIds.REMOTE_AGENT_EDITOR]: AccessRoleIds.AGENT_EDITOR,
};

export type ShareOfferSaveResult = {
  sent: number;
  revoked: number;
  /** Error codes of the changes that failed, such as RECIPIENT_NOT_ALLOWED. */
  failures: string[];
};

/**
 * Whether the sharing dialog works by consent for this resource, and how it saves: each added
 * user (or changed role) becomes an offer, each removed offer recipient is revoked at the version
 * the dialog loaded. Every change is tried; the result says which ones failed.
 */
export function useShareOfferMode(resourceType: ResourceType, resourceDbId?: string | null) {
  const { data: startupConfig } = useGetStartupConfig();
  const offerType = OFFER_TYPES[resourceType];
  const enabled = startupConfig?.shareOffersEnabled === true && offerType != null;
  const send = useSendShareOfferMutation();
  const revoke = useRevokeShareOfferMutation();

  const save = async ({
    send: toSend,
    revoke: toRevoke,
  }: {
    send: TPrincipal[];
    revoke: TPrincipal[];
  }): Promise<ShareOfferSaveResult> => {
    if (!offerType || !resourceDbId) return { sent: 0, revoked: 0, failures: [] };
    const sends = toSend.map((share) =>
      share.id && share.accessRoleId
        ? send.mutateAsync({
            resourceType: offerType,
            resourceId: resourceDbId,
            recipientId: share.id,
            accessRoleId: OFFER_ROLE[share.accessRoleId] ?? share.accessRoleId,
            permissionsResourceType: resourceType,
          })
        : Promise.reject(new Error('RECIPIENT_NOT_ALLOWED')),
    );
    const revokes = toRevoke.map((share) =>
      revoke.mutateAsync({
        offerId: share.shareOfferId as string,
        version: share.shareOfferVersion as number,
        resourceType,
        resourceId: resourceDbId,
      }),
    );
    const [sent, revoked] = await Promise.all([
      Promise.allSettled(sends),
      Promise.allSettled(revokes),
    ]);
    const failures = [...sent, ...revoked].flatMap((result) =>
      result.status === 'rejected'
        ? [getShareOfferErrorCode(result.reason) ?? 'SHARE_OFFER_FAILED']
        : [],
    );
    return {
      sent: sent.filter((result) => result.status === 'fulfilled').length,
      revoked: revoked.filter((result) => result.status === 'fulfilled').length,
      failures,
    };
  };

  return { enabled, save, isSaving: send.isLoading || revoke.isLoading };
}
