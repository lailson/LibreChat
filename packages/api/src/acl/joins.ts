import { SYSTEM_TENANT_ID } from '@librechat/data-schemas';

interface TenantStamped {
  tenantId?: string | null;
}

/** An ACL row after getResourcePermissions' `_id` joins, projected flat. */
export interface JoinedAclEntry<U extends TenantStamped, G extends TenantStamped> {
  accessRoleId?: string;
  /** Tenant of the joined access role; absent for the unstamped system catalog. */
  roleTenantId?: string | null;
  userInfo?: U;
  groupInfo?: G;
  [key: string]: unknown;
}

export type ScopedAclEntry<U, G> = Omit<
  JoinedAclEntry<TenantStamped, TenantStamped>,
  'roleTenantId' | 'userInfo' | 'groupInfo'
> & { userInfo?: U; groupInfo?: G };

/**
 * The concise `$lookup` form joins by `_id` alone (DocumentDB rejects the
 * sub-pipeline that could pin the tenant), so a planted or legacy ACL row can
 * point at another tenant's user, group or access role. Drop each joined
 * document that is not the active tenant's; access roles also keep the
 * unstamped system catalog (owner, editor, viewer) every tenant shares.
 */
export function scopeAclJoins<U extends TenantStamped, G extends TenantStamped>(
  entry: JoinedAclEntry<U, G>,
  tenantId: string | undefined,
): ScopedAclEntry<U, G> {
  const { roleTenantId, userInfo, groupInfo, accessRoleId, ...rest } = entry;
  if (!tenantId || tenantId === SYSTEM_TENANT_ID) {
    return { ...rest, accessRoleId, userInfo, groupInfo };
  }
  const inTenant = (joined?: TenantStamped) => joined?.tenantId === tenantId;
  return {
    ...rest,
    accessRoleId: roleTenantId == null || roleTenantId === tenantId ? accessRoleId : undefined,
    userInfo: inTenant(userInfo) ? userInfo : undefined,
    groupInfo: inTenant(groupInfo) ? groupInfo : undefined,
  };
}
