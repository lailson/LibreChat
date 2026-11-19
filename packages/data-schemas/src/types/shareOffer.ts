import type { Document, Types } from 'mongoose';

export type ShareResourceType = 'agent' | 'promptGroup';
export type ShareOfferStatus =
  | 'pending'
  | 'accepted'
  | 'declined'
  | 'deferred'
  | 'admin_direct'
  | 'revoked'
  | 'cancelled';

export type ShareOffer = {
  resourceType: ShareResourceType;
  resourceId: Types.ObjectId;
  senderId: Types.ObjectId;
  recipientId: Types.ObjectId;
  originGroupId?: Types.ObjectId;
  requestedRoleId: Types.ObjectId;
  status: ShareOfferStatus;
  decidedAt?: Date;
  remindAt?: Date;
  notificationReadAt?: Date;
  grantId?: Types.ObjectId;
  grantedPermBits?: 1 | 3 | 19;
  version: number;
  tenantId?: string;
  createdAt: Date;
  updatedAt: Date;
};

export type IShareOffer = ShareOffer & Document & { _id: Types.ObjectId };
