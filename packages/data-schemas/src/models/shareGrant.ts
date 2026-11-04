import type { Model } from 'mongoose';
import type { IShareGrant } from '~/types';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import shareGrantSchema from '~/schema/shareGrant';

export function createShareGrantModel(mongoose: typeof import('mongoose')): Model<IShareGrant> {
  applyTenantIsolation(shareGrantSchema);
  return mongoose.models.ShareGrant || mongoose.model<IShareGrant>('ShareGrant', shareGrantSchema);
}
