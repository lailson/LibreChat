import { SYSTEM_TENANT_ID } from '@librechat/data-schemas';

export interface TenantStamped {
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
 * Whether a document reached through an `_id` join belongs to the active
 * tenant. With no tenant or the system tenant there is nothing to scope.
 */
export function joinedInTenant(
  joined: TenantStamped | undefined,
  tenantId: string | undefined,
): boolean {
  if (!tenantId || tenantId === SYSTEM_TENANT_ID) {
    return true;
  }
  return joined?.tenantId === tenantId;
}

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
  return {
    ...rest,
    accessRoleId: roleTenantId == null || roleTenantId === tenantId ? accessRoleId : undefined,
    userInfo: joinedInTenant(userInfo, tenantId) ? userInfo : undefined,
    groupInfo: joinedInTenant(groupInfo, tenantId) ? groupInfo : undefined,
  };
}
