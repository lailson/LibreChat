import { Schema } from 'mongoose';
import type { IShareOffer } from '~/types';

const shareOfferSchema: Schema<IShareOffer> = new Schema<IShareOffer>(
  {
    resourceType: { type: String, enum: ['agent', 'promptGroup'], required: true },
    resourceId: { type: Schema.Types.ObjectId, required: true },
    senderId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    recipientId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    originGroupId: { type: Schema.Types.ObjectId, ref: 'Group' },
    requestedRoleId: { type: Schema.Types.ObjectId, ref: 'AccessRole', required: true },
    status: {
      type: String,
      enum: ['pending', 'accepted', 'declined', 'deferred', 'admin_direct', 'revoked', 'cancelled'],
      required: true,
    },
    decidedAt: Date,
    remindAt: Date,
    notificationReadAt: Date,
    grantId: { type: Schema.Types.ObjectId, ref: 'ShareGrant' },
    grantedPermBits: { type: Number, enum: [1, 3, 19] },
    version: { type: Number, default: 0, min: 0, required: true, validate: Number.isInteger },
    tenantId: String,
  },
  { timestamps: true },
);

shareOfferSchema.index(
  { resourceType: 1, resourceId: 1, recipientId: 1 },
  {
    unique: true,
    name: 'share_offer_active_unique',
    partialFilterExpression: {
      status: { $in: ['pending', 'deferred', 'accepted', 'admin_direct'] },
    },
  },
);
shareOfferSchema.index({
  tenantId: 1,
  recipientId: 1,
  status: 1,
  remindAt: 1,
  createdAt: 1,
  _id: 1,
});
shareOfferSchema.index({ tenantId: 1, senderId: 1, resourceType: 1, resourceId: 1 });

export default shareOfferSchema;
