import { Schema } from 'mongoose';
import type { IShareGrant } from '~/types';

const shareGrantSchema: Schema<IShareGrant> = new Schema<IShareGrant>(
  {
    offerId: { type: Schema.Types.ObjectId, ref: 'ShareOffer', required: true },
    resourceType: { type: String, enum: ['agent', 'remoteAgent', 'promptGroup'], required: true },
    resourceId: { type: Schema.Types.ObjectId, required: true },
    recipientId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    senderId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    originGroupId: { type: Schema.Types.ObjectId, ref: 'Group' },
    permBits: { type: Number, enum: [1, 3, 19], required: true },
    revokedAt: Date,
    tenantId: String,
  },
  { timestamps: true },
);

shareGrantSchema.index(
  { offerId: 1, resourceType: 1 },
  { unique: true, name: 'share_grant_origin_unique' },
);
shareGrantSchema.index({
  tenantId: 1,
  recipientId: 1,
  resourceType: 1,
  resourceId: 1,
  revokedAt: 1,
});

export default shareGrantSchema;
