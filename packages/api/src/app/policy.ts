import { logger } from '@librechat/data-schemas';
import { SystemRoles } from 'librechat-data-provider';
import type {
  AppConfig,
  RolePolicy,
  RecordedRolePolicy,
  RolePolicyBootReport,
} from '@librechat/data-schemas';
import { updateInterfacePermissions } from './permissions';

/** The interface policy boot applies, and the subset of it that librechat.yaml governs. */
export interface InterfaceRolePolicy {
  policy: RolePolicy;
  configured: RolePolicy;
}

/**
 * Calculate the base policy without getRoleByName's implicit global-role creation. Every key
 * `updateInterfacePermissions` writes comes from the YAML (an explicitly configured permission
 * type or the memory settings); it is collected apart so base values never pass as YAML.
 */
export async function buildInterfaceRolePolicy(
  appConfig: AppConfig,
  base: RolePolicy,
): Promise<InterfaceRolePolicy> {
  const policy = structuredClone(base);
  const configured: RolePolicy = {};
  await updateInterfacePermissions({
    appConfig,
    getRoleByName: async (name) => ({ permissions: policy[name as SystemRoles] ?? {} }),
    updateAccessPermissions: async (name, updates) => {
      const role = name as SystemRoles;
      const permissions = (policy[role] ??= {});
      for (const [type, block] of Object.entries(updates)) {
        for (const [key, value] of Object.entries(block)) {
          if (typeof value === 'boolean') {
            (permissions[type] ??= {})[key] = value;
            ((configured[role] ??= {})[type] ??= {})[key] = value;
          }
        }
      }
    },
  });
  return { policy, configured };
}

function mismatch(): Error {
  return Object.assign(
    new Error('Role policy does not match the last application boot; boot this version'),
    { code: 'ROLE_POLICY_BOOT_MISMATCH' },
  );
}

/**
 * Offline tools must compute the YAML policy that this version's boot last applied. Before G1
 * every configured key must be recorded on the base roles. After G1 the tenant keys that still
 * follow boot (provenance, unchanged, not overridden) must agree; keys boot never applied to
 * this tenant cannot be checked. Nothing recorded at all is refused.
 */
export function assertBootRolePolicy(
  configured: RolePolicy,
  recorded: RecordedRolePolicy | null,
): void {
  if (recorded === null) {
    throw mismatch();
  }
  for (const [name, permissions] of Object.entries(configured)) {
    for (const [type, block] of Object.entries(permissions ?? {})) {
      for (const [key, value] of Object.entries(block)) {
        const stored = recorded.policy[name as SystemRoles]?.[type]?.[key];
        if (recorded.source === 'tenant' && stored === undefined) {
          continue;
        }
        if (stored !== value) {
          throw mismatch();
        }
      }
    }
  }
}

export async function configureInterfacePermissions({
  appConfig,
  getInterfaceRolePolicy,
  applyInterfaceRolePolicy,
}: {
  appConfig: AppConfig;
  getInterfaceRolePolicy: () => Promise<RolePolicy>;
  applyInterfaceRolePolicy: (
    policy: RolePolicy,
    configured: RolePolicy,
  ) => Promise<RolePolicyBootReport>;
}): Promise<RolePolicyBootReport> {
  const { policy, configured } = await buildInterfaceRolePolicy(
    appConfig,
    await getInterfaceRolePolicy(),
  );
  const report = await applyInterfaceRolePolicy(policy, configured);
  if (report.failed.length) {
    // Tenant ids, fixed role names and stable codes only: no user data, no error messages.
    logger.warn('[rolePolicy] Boot skipped tenant role policy for some tenants', {
      skipped: report.failed.length,
      tenants: report.tenants,
      failed: report.failed.map(({ tenantId, role, code }) => ({
        tenantId,
        ...(role ? { role } : {}),
        code,
      })),
    });
  }
  return report;
}
