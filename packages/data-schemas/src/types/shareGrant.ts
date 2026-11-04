import type { Document, Types } from 'mongoose';
import type { ShareResourceType } from './shareOffer';

export type ShareGrant = {
  offerId: Types.ObjectId;
  resourceType: ShareResourceType | 'remoteAgent';
  resourceId: Types.ObjectId;
  recipientId: Types.ObjectId;
  senderId: Types.ObjectId;
  originGroupId?: Types.ObjectId;
  permBits: number;
  revokedAt?: Date;
  tenantId?: string;
  createdAt: Date;
  updatedAt: Date;
};

export type IShareGrant = ShareGrant & Document & { _id: Types.ObjectId };
