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
 * Catalog resources whose public sharing only an ADMIN may change while share offers are on; the
 * server enforces the same rule. A conversation shared link is public by nature and stays
 * governed by its own permission.
 */
const ADMIN_PUBLIC_TYPES: ReadonlySet<ResourceType> = new Set([
  ResourceType.AGENT,
  ResourceType.REMOTE_AGENT,
  ResourceType.PROMPTGROUP,
  ResourceType.MCPSERVER,
  ResourceType.SKILL,
]);

/**
 * A remote agent is shared through its agent's offer, whose role must be an agent role; the
 * accepted offer grants the same access on the agent and on its remote endpoint.
 */
const OFFER_ROLE: Partial<Record<AccessRoleIds, AccessRoleIds>> = {
  [AccessRoleIds.REMOTE_AGENT_VIEWER]: AccessRoleIds.AGENT_VIEWER,
  [AccessRoleIds.REMOTE_AGENT_EDITOR]: AccessRoleIds.AGENT_EDITOR,
};

export type ShareOfferFailure = {
  /** The person the change was for, as the dialog shows them. */
  name: string;
  /** The stable code the change failed with, such as RECIPIENT_NOT_ALLOWED or CONFLICT. */
  code: string;
};

export type ShareOfferSaveResult = {
  sent: number;
  revoked: number;
  failures: ShareOfferFailure[];
};

const nameOf = (share: TPrincipal) => share.name || share.email || share.id || '';

/**
 * Whether the sharing dialog works by consent for this resource (`enabled`), whether only an
 * ADMIN may change its public sharing (`publicAdminOnly`), and how it saves: each added
 * user (or changed role) becomes an offer, each removed offer recipient is revoked at the version
 * the dialog loaded. Every change is tried; the result names the people whose change failed.
 */
export function useShareOfferMode(resourceType: ResourceType, resourceDbId?: string | null) {
  const { data: startupConfig } = useGetStartupConfig();
  const offerType = OFFER_TYPES[resourceType];
  const offersOn = startupConfig?.shareOffersEnabled === true;
  const enabled = offersOn && offerType != null;
  const publicAdminOnly = offersOn && ADMIN_PUBLIC_TYPES.has(resourceType);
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
    /** Someone with no local account id cannot be offered anything; no request is made. */
    const unreachable = toSend.filter((share) => !share.id || !share.accessRoleId);
    const sendable = toSend.filter((share) => share.id && share.accessRoleId);
    const settle = (shares: TPrincipal[], run: (share: TPrincipal) => Promise<unknown>) =>
      Promise.all(
        shares.map((share) =>
          run(share).then(
            () => null,
            (error: unknown): ShareOfferFailure => ({
              name: nameOf(share),
              code: getShareOfferErrorCode(error) ?? 'SHARE_OFFER_FAILED',
            }),
          ),
        ),
      );
    const [sent, revoked] = await Promise.all([
      settle(sendable, (share) =>
        send.mutateAsync({
          resourceType: offerType,
          resourceId: resourceDbId,
          recipientId: share.id as string,
          accessRoleId:
            OFFER_ROLE[share.accessRoleId as AccessRoleIds] ??
            (share.accessRoleId as AccessRoleIds),
          permissionsResourceType: resourceType,
        }),
      ),
      settle(toRevoke, (share) =>
        revoke.mutateAsync({
          offerId: share.shareOfferId as string,
          version: share.shareOfferVersion as number,
          resourceType,
          resourceId: resourceDbId,
        }),
      ),
    ]);
    const failed = (results: Array<ShareOfferFailure | null>) =>
      results.filter((result): result is ShareOfferFailure => result != null);
    return {
      sent: sent.length - failed(sent).length,
      revoked: revoked.length - failed(revoked).length,
      failures: [
        ...unreachable.map((share) => ({ name: nameOf(share), code: 'RECIPIENT_NOT_ALLOWED' })),
        ...failed(sent),
        ...failed(revoked),
      ],
    };
  };

  return { enabled, publicAdminOnly, save, isSaving: send.isLoading || revoke.isLoading };
}
