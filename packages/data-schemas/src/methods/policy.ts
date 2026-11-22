import { CacheKeys, SystemRoles, roleDefaults, permissionsSchema } from 'librechat-data-provider';
import type {
  RolePolicy,
  RoleDeps,
  RolePolicyOptions,
  RolePolicyChange,
  RolePolicyBootReport,
} from '~/types/role';
import { runAsSystem, tenantStorage, scopedCacheKey } from '~/config/tenantContext';
import logger from '~/config/winston';

type Permissions = Record<string, Record<string, boolean>>;
type PolicyRole = {
  name: SystemRoles;
  tenantId?: string;
  permissions?: Permissions;
  inheritedPermissions?: Permissions;
  permissionOverrides?: string[];
};

/** Only schema-declared interface permission leaves may cross the policy boundary. */
export function interfacePermissions(permissions: Permissions): Permissions {
  const parsed = permissionsSchema.partial().safeParse(permissions);
  if (!parsed.success) {
    throw new Error('Invalid interface role policy');
  }
  const result: Permissions = {};
  for (const [type, block] of Object.entries(permissions)) {
    const allowed = parsed.data[type as keyof typeof parsed.data];
    if (!allowed) {
      continue;
    }
    for (const [key, value] of Object.entries(block)) {
      if (typeof value === 'boolean' && Object.prototype.hasOwnProperty.call(allowed, key)) {
        (result[type] ??= {})[key] = value;
      }
    }
  }
  return result;
}

/** A role changed between the policy read and its guarded write. */
export class RolePolicyConflictError extends Error {
  readonly code = 'ROLE_POLICY_CONFLICT';
  constructor(
    readonly role: SystemRoles,
    readonly key: string,
  ) {
    super('Role policy changed concurrently; retry the backfill');
    this.name = 'RolePolicyConflictError';
  }
}

/** A role failed during reconciliation for a reason other than a concurrent edit. */
export class RolePolicyRoleError extends Error {
  readonly code = 'ROLE_POLICY_TENANT_FAILED';
  constructor(
    readonly role: SystemRoles,
    readonly cause: unknown,
  ) {
    super(`Role policy failed for role ${role}: ${(cause as Error)?.message ?? 'unknown error'}`);
    this.name = 'RolePolicyRoleError';
  }
}

/** Losing the database is fleet-wide, never one tenant's problem: boot must stop. */
function isInfrastructureError(mongoose: typeof import('mongoose'), error: unknown): boolean {
  const { mongo } = mongoose;
  return (
    error instanceof mongo.MongoNetworkError ||
    error instanceof mongo.MongoServerSelectionError ||
    error instanceof mongo.MongoNotConnectedError ||
    error instanceof mongo.MongoTopologyClosedError ||
    (error as Error)?.name === 'MongooseServerSelectionError'
  );
}

/** Boot retries a conflicting tenant once with a fresh read before skipping it. */
const BOOT_CONFLICT_ATTEMPTS = 2;

function leaves(permissions: Permissions, prefix: string): Record<string, boolean> {
  const set: Record<string, boolean> = {};
  for (const [type, block] of Object.entries(permissions)) {
    for (const [key, value] of Object.entries(block)) {
      set[`${prefix}.${type}.${key}`] = value;
    }
  }
  return set;
}

export function createRolePolicyMethods(
  mongoose: typeof import('mongoose'),
  deps: RoleDeps,
): {
  initialPolicy: (name: SystemRoles) => Promise<Permissions>;
  setInitialRolePolicy: (policy: RolePolicy) => void;
  getInterfaceRolePolicy: () => Promise<RolePolicy>;
  getBootRolePolicy: () => Promise<RolePolicy | null>;
  reconcileRolePolicy: (
    tenantId: string,
    policy: RolePolicy,
    options?: RolePolicyOptions,
  ) => Promise<RolePolicyChange[]>;
  applyInterfaceRolePolicy: (policy: RolePolicy) => Promise<RolePolicyBootReport>;
  getRolePolicyBootReport: () => RolePolicyBootReport | null;
} {
  let activePolicy: RolePolicy | undefined;
  let bootReport: RolePolicyBootReport | null = null;
  const names = [SystemRoles.USER, SystemRoles.ADMIN];

  async function getInterfaceRolePolicy(): Promise<RolePolicy> {
    const roles = await runAsSystem(() =>
      mongoose.models.Role.find({
        tenantId: null,
        name: { $in: names },
      })
        .lean<PolicyRole[]>()
        .exec(),
    );
    const policy: RolePolicy = {};
    for (const name of names) {
      const base = roles.find((role) => role.name === name);
      const permissions: Permissions = structuredClone(roleDefaults[name].permissions);
      for (const [type, block] of Object.entries(base?.permissions ?? {})) {
        permissions[type] = { ...permissions[type], ...block };
      }
      policy[name] = interfacePermissions(permissions);
    }
    return policy;
  }

  /** Policy the last boot recorded on base roles; null once G1 moved every base role. */
  async function getBootRolePolicy(): Promise<RolePolicy | null> {
    const roles = await runAsSystem(() =>
      mongoose.models.Role.find({ tenantId: null, name: { $in: names } })
        .select('name inheritedPermissions')
        .lean<PolicyRole[]>()
        .exec(),
    );
    if (!roles.length) {
      return null;
    }
    return Object.fromEntries(roles.map((role) => [role.name, role.inheritedPermissions ?? {}]));
  }

  async function initialPolicy(name: SystemRoles): Promise<Permissions> {
    return structuredClone((activePolicy ?? (await getInterfaceRolePolicy()))[name] ?? {});
  }

  async function evict(tenantId: string | null, name: string) {
    const cache = deps.getCache?.(CacheKeys.ROLES);
    if (!cache) {
      return;
    }
    await tenantStorage.run({ tenantId: tenantId ?? undefined }, () =>
      cache.set(scopedCacheKey(name), null),
    );
  }

  async function reconcileRolePolicy(
    tenantId: string,
    policy: RolePolicy,
    options: RolePolicyOptions = {},
  ): Promise<RolePolicyChange[]> {
    if (!/^[-a-zA-Z0-9_.]{1,128}$/.test(tenantId) || tenantId === '__SYSTEM__') {
      throw new Error('A valid tenant ID is required');
    }
    return tenantStorage.run({ tenantId }, async () => {
      const roles = await mongoose.models.Role.find({ tenantId, name: { $in: names } })
        .lean<PolicyRole[]>()
        .exec();
      const changes: RolePolicyChange[] = [];
      for (const role of roles) {
        try {
          changes.push(...(await reconcileRole(tenantId, role, policy, options)));
        } catch (error) {
          if (error instanceof RolePolicyConflictError || isInfrastructureError(mongoose, error)) {
            throw error;
          }
          throw new RolePolicyRoleError(role.name, error);
        }
      }
      return changes;
    });
  }

  async function reconcileRole(
    tenantId: string,
    role: PolicyRole,
    policy: RolePolicy,
    options: RolePolicyOptions,
  ): Promise<RolePolicyChange[]> {
    const changes: RolePolicyChange[] = [];
    const approved = new Set(options.approved ?? []);
    const inherited = role.inheritedPermissions ?? {};
    const defaults: Permissions = roleDefaults[role.name].permissions;
    const target = interfacePermissions(policy[role.name] ?? {});
    for (const [type, block] of Object.entries(target)) {
      for (const [key, value] of Object.entries(block)) {
        const path = `${type}.${key}`;
        const current = role.permissions?.[type]?.[key];
        const previous = inherited[type]?.[key];
        if (role.permissionOverrides?.includes(path)) {
          continue;
        }
        // With provenance, a divergence from the last inherited value is an override.
        // Without it, preserve every legacy divergence from the code default.
        if (current !== undefined && current !== (previous ?? defaults[type]?.[key])) {
          continue;
        }
        if (previous !== undefined && current === value) {
          continue;
        }
        // Without provenance, an existing value may be an explicit admin choice that
        // happens to equal the code default; only a per-key approval may claim it.
        const unproven = previous === undefined && current !== undefined;
        const adoption = unproven && current === value;
        const change: RolePolicyChange = {
          role: role.name,
          key: path,
          before: current ?? null,
          after: value,
          ambiguous: unproven && !adoption,
          adoption,
          applied: false,
        };
        changes.push(change);
        if (options.dryRun !== false || (unproven && !approved.has(`${role.name}.${path}`))) {
          continue;
        }
        const result = await mongoose.models.Role.updateOne(
          {
            name: role.name,
            tenantId,
            [`permissions.${path}`]: current ?? { $exists: false },
            permissionOverrides: { $ne: path },
          },
          {
            $set: {
              [`permissions.${path}`]: value,
              [`inheritedPermissions.${path}`]: value,
            },
          },
        );
        if (result.matchedCount !== 1) {
          throw new RolePolicyConflictError(role.name, path);
        }
        change.applied = true;
      }
    }
    // Also evict on retries after a previous database write succeeded but eviction failed.
    if (options.dryRun === false) {
      await evict(tenantId, role.name);
    }
    return changes;
  }

  function setInitialRolePolicy(policy: RolePolicy): void {
    const validated: RolePolicy = {};
    for (const name of names) {
      validated[name] = interfacePermissions(policy[name] ?? roleDefaults[name].permissions);
    }
    activePolicy = validated;
  }

  /**
   * Boot never aborts on one tenant's failure: a concurrent edit is retried once, any other
   * tenant error is logged and reported. Only a lost database connection stops the boot.
   */
  async function reconcileAtBoot(
    tenantId: string,
    policy: RolePolicy,
  ): Promise<RolePolicyBootReport['failed'][number] | null> {
    for (let attempt = 1; ; attempt++) {
      try {
        await reconcileRolePolicy(tenantId, policy, { dryRun: false });
        return null;
      } catch (error) {
        if (isInfrastructureError(mongoose, error)) {
          throw error;
        }
        if (error instanceof RolePolicyConflictError) {
          if (attempt < BOOT_CONFLICT_ATTEMPTS) {
            continue;
          }
          logger.warn('[rolePolicy] Skipped tenant role policy after a concurrent edit', {
            tenantId,
            role: error.role,
            key: error.key,
          });
          return { tenantId, role: error.role, code: error.code };
        }
        const role = error instanceof RolePolicyRoleError ? error.role : undefined;
        const cause = error instanceof RolePolicyRoleError ? error.cause : error;
        const code = 'ROLE_POLICY_TENANT_FAILED';
        // Error names only: messages from a corrupted document can echo its contents.
        logger.error('[rolePolicy] Skipped tenant role policy after an error', {
          tenantId,
          role,
          code,
          error: (cause as Error)?.name ?? 'Error',
        });
        return { tenantId, role, code };
      }
    }
  }

  async function applyInterfaceRolePolicy(policy: RolePolicy): Promise<RolePolicyBootReport> {
    setInitialRolePolicy(policy);
    const validated = activePolicy!;
    return runAsSystem(async () => {
      // Update only existing base roles: G1 may have moved both to a tenant. Merge by key so
      // permission leaves outside the interface policy survive every boot.
      for (const name of names) {
        const permissions = validated[name] ?? {};
        await mongoose.models.Role.updateOne(
          { name, tenantId: null },
          {
            $set: {
              ...leaves(permissions, 'permissions'),
              ...leaves(permissions, 'inheritedPermissions'),
            },
          },
        );
        await evict(null, name);
      }
      const tenants: string[] = await mongoose.models.Role.distinct('tenantId', {
        tenantId: { $type: 'string', $ne: '__SYSTEM__' },
        name: { $in: names },
      });
      // Independent partitions run together; one tenant's failure never stops the others.
      const results = await Promise.allSettled(
        tenants.map((tenantId) => reconcileAtBoot(tenantId, validated)),
      );
      const failure = results.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      if (failure) {
        throw failure.reason;
      }
      const failed = results.flatMap((result) =>
        result.status === 'fulfilled' && result.value ? [result.value] : [],
      );
      bootReport = { tenants: tenants.length, failed };
      return bootReport;
    });
  }

  return {
    initialPolicy,
    setInitialRolePolicy,
    getInterfaceRolePolicy,
    getBootRolePolicy,
    reconcileRolePolicy,
    applyInterfaceRolePolicy,
    getRolePolicyBootReport: () => bootReport,
  };
}
