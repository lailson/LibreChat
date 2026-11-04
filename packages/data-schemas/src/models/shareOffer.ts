import type { Model } from 'mongoose';
import type { IShareOffer } from '~/types';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import shareOfferSchema from '~/schema/shareOffer';

export function createShareOfferModel(mongoose: typeof import('mongoose')): Model<IShareOffer> {
  applyTenantIsolation(shareOfferSchema);
  return mongoose.models.ShareOffer || mongoose.model<IShareOffer>('ShareOffer', shareOfferSchema);
}
