import { SystemRoles } from 'librechat-data-provider';
import type { AppConfig, RolePolicy } from '@librechat/data-schemas';
import { updateInterfacePermissions } from './permissions';

/** Calculate base policy without getRoleByName's implicit global-role creation. */
export async function buildInterfaceRolePolicy(
  appConfig: AppConfig,
  base: RolePolicy,
): Promise<RolePolicy> {
  const policy = structuredClone(base);
  await updateInterfacePermissions({
    appConfig,
    getRoleByName: async (name) => ({ permissions: policy[name as SystemRoles] ?? {} }),
    updateAccessPermissions: async (name, updates) => {
      const permissions = (policy[name as SystemRoles] ??= {});
      for (const [type, block] of Object.entries(updates)) {
        for (const [key, value] of Object.entries(block)) {
          if (typeof value === 'boolean') {
            (permissions[type] ??= {})[key] = value;
          }
        }
      }
    },
  });
  return policy;
}

/** The CLI must compute the policy that this version's boot last recorded on base roles. */
export function assertBootRolePolicy(policy: RolePolicy, recorded: RolePolicy | null): void {
  if (recorded === null) {
    return;
  }
  for (const [name, permissions] of Object.entries(policy)) {
    for (const [type, block] of Object.entries(permissions ?? {})) {
      for (const [key, value] of Object.entries(block)) {
        if (recorded[name as SystemRoles]?.[type]?.[key] !== value) {
          throw Object.assign(
            new Error('Role policy does not match the last application boot; boot this version'),
            { code: 'ROLE_POLICY_BOOT_MISMATCH' },
          );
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
  applyInterfaceRolePolicy: (policy: RolePolicy) => Promise<void>;
}): Promise<void> {
  const policy = await buildInterfaceRolePolicy(appConfig, await getInterfaceRolePolicy());
  await applyInterfaceRolePolicy(policy);
}
