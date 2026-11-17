import type { AccessRoleIds } from '../accessPermissions';

/** Agents and prompt groups are shared by consent; other resources keep direct grants. */
export type TShareOfferResourceType = 'agent' | 'promptGroup';

export type TShareOfferStatus =
  | 'pending'
  | 'deferred'
  | 'accepted'
  | 'declined'
  | 'revoked'
  | 'cancelled'
  | 'admin_direct';

/** An offer as the recipient's inbox lists it: only pending and deferred offers are listed. */
export type TShareOffer = {
  id: string;
  resourceType: TShareOfferResourceType;
  resourceId: string;
  senderId: string;
  recipientId: string;
  requestedRoleId: string;
  status: TShareOfferStatus;
  /** Every decision names the version it was taken on; a stale one answers 409. */
  version: number;
  remindAt?: string;
  createdAt: string;
  senderName?: string;
  resourceName?: string;
  accessRoleId?: AccessRoleIds;
};

export type TShareOfferInbox = {
  offers: TShareOffer[];
  /** Present while older offers remain; pass it back as `cursor`. */
  nextCursor?: string;
};

export type TShareOfferDecision = {
  status: TShareOfferStatus;
  version: number;
};

export type TSendShareOfferRequest = {
  resourceType: TShareOfferResourceType;
  resourceId: string;
  recipientId: string;
  accessRoleId: AccessRoleIds;
};

export type TSendShareOfferResponse = {
  offerId: string;
  status: TShareOfferStatus;
  version?: number;
  replacedOfferId?: string;
};

export type TShareOfferVersionRef = { offerId: string; version: number };

export type TDeferShareOfferRequest = TShareOfferVersionRef & {
  /** ISO time, in the future, when the offer comes back as a reminder. */
  remindAt: string;
};
