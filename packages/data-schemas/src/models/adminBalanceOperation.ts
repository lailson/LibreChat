import type { Model } from 'mongoose';
import type * as t from '~/types';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import adminBalanceOperationSchema from '~/schema/adminBalanceOperation';

export function createAdminBalanceOperationModel(
  mongoose: typeof import('mongoose'),
): Model<t.IAdminBalanceOperation> {
  applyTenantIsolation(adminBalanceOperationSchema);
  return (
    mongoose.models.AdminBalanceOperation ||
    mongoose.model<t.IAdminBalanceOperation>(
      'AdminBalanceOperation',
      adminBalanceOperationSchema,
      'adminbalanceoperations',
    )
  );
}
