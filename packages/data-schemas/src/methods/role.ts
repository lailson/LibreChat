import {
  AUTH_USER_DOC_BY_ID_PREFIX,
  CacheKeys,
  SystemRoles,
  roleDefaults,
  permissionsSchema,
  removeNullishValues,
} from 'librechat-data-provider';
import type { Model } from 'mongoose';
import type { IRole, IUser, RoleDeps } from '~/types';
import {
  scopedCacheKey,
  getTenantId,
  runAsSystem,
  tenantStorage,
  SYSTEM_TENANT_ID,
} from '~/config/tenantContext';
import { createRolePolicyMethods } from './policy';
import { escapeRegExp } from '~/utils/string';
import logger from '~/config/winston';

const systemRoleValues = new Set<string>(Object.values(SystemRoles));

/** Case-insensitive check — the legacy roles route uppercases params. */
function isSystemRoleName(name: string): boolean {
  return systemRoleValues.has(name.toUpperCase());
}

function isAuthUserDocCacheEnabled(): boolean {
  return process.env.AUTH_USER_CACHE_MODE === 'on';
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 11000
  );
}

/** Without a tenant only the base partition is eligible, never another tenant's role. */
function basePartitionFilter(): { tenantId?: null } {
  const tenantId = getTenantId();
  return !tenantId || tenantId === SYSTEM_TENANT_ID ? { tenantId: null } : {};
}

export class RoleConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RoleConflictError';
  }
}

export type { RoleDeps } from '~/types/role';

export function createRoleMethods(
  mongoose: typeof import('mongoose'),
  deps: RoleDeps = {},
): {
  getInterfaceRolePolicy: ReturnType<typeof createRolePolicyMethods>['getInterfaceRolePolicy'];
  setInitialRolePolicy: ReturnType<typeof createRolePolicyMethods>['setInitialRolePolicy'];
  getBootRolePolicy: ReturnType<typeof createRolePolicyMethods>['getBootRolePolicy'];
  reconcileRolePolicy: ReturnType<typeof createRolePolicyMethods>['reconcileRolePolicy'];
  applyInterfaceRolePolicy: ReturnType<typeof createRolePolicyMethods>['applyInterfaceRolePolicy'];
  listRoles: (options?: {
    limit?: number;
    offset?: number;
  }) => Promise<Pick<IRole, '_id' | 'name' | 'description'>[]>;
  countRoles: () => Promise<number>;
  initializeRoles: () => Promise<void>;
  ensureRolesForTenant: (tenantId: string) => Promise<void>;
  getRoleByName: (roleName: string, fieldsToSelect?: string | string[] | null) => Promise<IRole>;
  findRolesByNames: (
    roleNames: string[],
    fieldsToSelect?: string | string[] | null,
  ) => Promise<IRole[]>;
  updateRoleByName: (
    roleName: string,
    updates: Partial<IRole>,
    explicitPermissions?: Record<string, Record<string, boolean>>,
  ) => Promise<IRole>;
  updateAccessPermissions: (
    roleName: string,
    permissionsUpdate: Record<string, Record<string, boolean>>,
    roleData?: IRole,
  ) => Promise<void>;
  migrateRoleSchema: (roleName?: string) => Promise<number>;
  createRoleByName: (roleData: Partial<IRole>) => Promise<IRole>;
  deleteRoleByName: (roleName: string) => Promise<IRole | null>;
  updateUsersByRole: (oldRole: string, newRole: string) => Promise<void>;
  findUserIdsByRole: (roleName: string) => Promise<string[]>;
  updateUsersRoleByIds: (userIds: string[], newRole: string) => Promise<void>;
  listUsersByRole: (
    roleName: string,
    options?: { limit?: number; offset?: number },
  ) => Promise<IUser[]>;
  countUsersByRole: (roleName: string, options?: { tenantId?: string | null }) => Promise<number>;
} {
  const policy = createRolePolicyMethods(mongoose, deps);

  async function getInitialRole(roleName: SystemRoles, tenantId?: string | null) {
    if (!tenantId || tenantId === SYSTEM_TENANT_ID) {
      return roleDefaults[roleName];
    }
    const permissions = await policy.initialPolicy(roleName);
    return { ...roleDefaults[roleName], permissions, inheritedPermissions: permissions };
  }

  /**
   * Initialize default roles in the system.
   * Creates the default roles (ADMIN, USER) if they don't exist in the database.
   * Updates existing roles with new permission types if they're missing.
   */
  async function initializeRoles(): Promise<void> {
    return runAsSystem(async () => {
      const base = await mongoose.models.Role.exists({
        tenantId: null,
        name: { $in: [SystemRoles.USER, SystemRoles.ADMIN] },
      });
      if (!base && (await isTenantPartitioned())) {
        return;
      }
      await initializeRolesInPartition(null);
    });
  }

  /**
   * G1 stamps users as well as roles, so a momentarily empty tenant role partition still
   * reads as partitioned; system-partition records never count.
   */
  async function isTenantPartitioned(): Promise<boolean> {
    const tenantId = { $type: 'string', $ne: SYSTEM_TENANT_ID };
    return runAsSystem(async () => {
      const [role, user] = await Promise.all([
        mongoose.models.Role.exists({ tenantId }),
        mongoose.models.User?.exists({ tenantId }),
      ]);
      return Boolean(role || user);
    });
  }

  async function ensureRolesForTenant(tenantId: string): Promise<void> {
    if (
      typeof tenantId !== 'string' ||
      !tenantId.trim() ||
      tenantId === SYSTEM_TENANT_ID ||
      tenantId !== tenantId.trim()
    ) {
      throw new Error('A valid tenant ID is required');
    }
    return tenantStorage.run({ tenantId }, async () => initializeRolesInPartition(tenantId));
  }

  async function initializeRolesInPartition(tenantId: string | null): Promise<void> {
    for (const roleName of [SystemRoles.ADMIN, SystemRoles.USER]) {
      await initializeRoleInPartition(roleName, tenantId);
    }
  }

  /**
   * Find-then-save: when another replica or request inserts the role between the read and
   * the save, the unique `{ name, tenantId }` index rejects ours. That role now exists, so
   * reread it and backfill it once instead of failing boot or the request.
   */
  async function initializeRoleInPartition(
    roleName: SystemRoles,
    tenantId: string | null,
    retried = false,
  ): Promise<void> {
    const Role = mongoose.models.Role;
    // Strict mode hides off-schema SHARED_GLOBAL and won't $unset it on save; migrate it via the raw driver.
    // eslint-disable-next-line no-restricted-syntax -- Raw read is required to see the off-schema field; tenantId explicitly fences the partition.
    const legacyDoc = await Role.collection.findOne({ name: roleName, tenantId });
    if (legacyDoc?.permissions) {
      const set: Record<string, unknown> = {};
      const unset: Record<string, ''> = {};
      for (const permType of ['PROMPTS', 'AGENTS']) {
        const block = legacyDoc.permissions[permType];
        if (block && 'SHARED_GLOBAL' in block) {
          if (!('SHARE' in block)) {
            set[`permissions.${permType}.SHARE`] = block.SHARED_GLOBAL;
          }
          unset[`permissions.${permType}.SHARED_GLOBAL`] = '';
        }
      }
      if (Object.keys(unset).length) {
        const update: Record<string, unknown> = { $unset: unset };
        if (Object.keys(set).length) {
          update.$set = set;
        }
        // eslint-disable-next-line no-restricted-syntax -- Raw $unset is required for the off-schema field; tenantId explicitly fences the partition.
        await Role.collection.updateOne({ name: roleName, tenantId }, update);
      }
    }
    let role = await Role.findOne({ name: roleName, tenantId });
    const defaultPerms = roleDefaults[roleName].permissions;
    // Tenant partitions fill missing leaves from the boot policy and record that provenance.
    const inherited: Record<string, Record<string, boolean>> = tenantId
      ? await policy.initialPolicy(roleName)
      : {};
    const aboveDefault: string[] = [];
    const recordGrant = (permType: string, field: string, value: unknown) => {
      const block = defaultPerms[permType as keyof typeof defaultPerms] as
        | Record<string, unknown>
        | undefined;
      // A key missing from the code default counts as denied there. validatePolicy keeps only
      // schema keys, which all have defaults today; this covers a key added without one.
      if (value === true && block?.[field] !== true) {
        aboveDefault.push(`${permType}.${field}`);
      }
    };
    const fill = (permType: string, field: string) => {
      const value = inherited[permType]?.[field];
      if (value === undefined) {
        return (defaultPerms[permType as keyof typeof defaultPerms] as Record<string, unknown>)[
          field
        ];
      }
      role!.set(`inheritedPermissions.${permType}.${field}`, value);
      recordGrant(permType, field, value);
      return value;
    };

    const isNew = !role;
    if (!role) {
      role = new Role({
        ...(await getInitialRole(roleName, tenantId)),
        description: '',
        ...(tenantId ? { tenantId } : {}),
      });
      for (const [permType, block] of Object.entries(inherited)) {
        for (const [field, value] of Object.entries(block)) {
          recordGrant(permType, field, value);
        }
      }
    } else {
      if (role.description == null) {
        role.description = '';
      }
      const permissions = role.toObject()?.permissions ?? {};
      role.permissions = role.permissions || {};
      for (const permType of Object.keys(defaultPerms)) {
        const defaultBlock = defaultPerms[permType as keyof typeof defaultPerms] as Record<
          string,
          unknown
        >;
        const existingBlock = permissions[permType] as Record<string, unknown> | null | undefined;
        const mergedBlock: Record<string, unknown> = { ...existingBlock };
        for (const field of Object.keys(defaultBlock)) {
          if (mergedBlock[field] == null) {
            mergedBlock[field] = fill(permType, field);
          }
        }
        role.permissions[permType] = mergedBlock;
      }
    }
    try {
      await role.save();
    } catch (error) {
      if (isNew && !retried && isDuplicateKeyError(error)) {
        return initializeRoleInPartition(roleName, tenantId, true);
      }
      throw error;
    }
    if (tenantId && aboveDefault.length) {
      // The base (or loaded policy) grants more than code defaults; a new tenant inherits it.
      logger.warn('[roles] Tenant role inherited grants above the code default', {
        tenantId,
        role: roleName,
        keys: aboveDefault,
      });
    }
  }

  /**
   * List all roles in the system. Returns only name and description (projected).
   */
  async function listRoles(options?: {
    limit?: number;
    offset?: number;
  }): Promise<Pick<IRole, '_id' | 'name' | 'description'>[]> {
    const Role = mongoose.models.Role as Model<IRole>;
    const limit = options?.limit ?? 50;
    const offset = options?.offset ?? 0;
    return await Role.find({})
      .select('name description')
      .sort({ name: 1 })
      .skip(offset)
      .limit(limit)
      .lean();
  }

  async function countRoles(): Promise<number> {
    const Role = mongoose.models.Role;
    return await Role.countDocuments({});
  }

  /**
   * Retrieve a role by name and convert the found role document to a plain object.
   * If the role with the given name doesn't exist and the name is a system defined role,
   * create it and return the lean version.
   */
  async function getRoleByName(
    roleName: string,
    fieldsToSelect: string | string[] | null = null,
  ): Promise<IRole> {
    const cache = deps.getCache?.(CacheKeys.ROLES);
    try {
      // A projected cached role may omit tenantId, so a system lookup must read the
      // explicitly fenced base role from MongoDB instead of trusting the global cache.
      if (cache && getTenantId() !== SYSTEM_TENANT_ID) {
        const cachedRole = await cache.get(scopedCacheKey(roleName));
        if (cachedRole) {
          return cachedRole as IRole;
        }
      }
      const Role = mongoose.models.Role;
      const tenantId = getTenantId();
      const readRole = () => {
        let query = Role.findOne({ name: roleName, ...basePartitionFilter() });
        if (fieldsToSelect) {
          query = query.select(fieldsToSelect);
        }
        return query.lean().exec();
      };
      let role = await readRole();

      const isBase = !tenantId || tenantId === SYSTEM_TENANT_ID;
      if (!role && systemRoleValues.has(roleName) && !(isBase && (await isTenantPartitioned()))) {
        try {
          const newRole = await new Role(
            await getInitialRole(roleName as SystemRoles, tenantId),
          ).save();
          if (cache) {
            await cache.set(scopedCacheKey(roleName), newRole);
          }
          return newRole.toObject() as IRole;
        } catch (error) {
          if (!isDuplicateKeyError(error)) {
            throw error;
          }
          // Another replica or request created it after our read: serve theirs like any read.
          role = await readRole();
          if (!role) {
            throw error;
          }
        }
      }
      if (cache) {
        await cache.set(scopedCacheKey(roleName), role);
      }
      return role as unknown as IRole;
    } catch (error) {
      throw new Error(`Failed to retrieve or create role: ${(error as Error).message}`);
    }
  }

  /**
   * Find roles by name without using or populating the shared role-name cache.
   * Use this for tenant-scoped authorization lookups where the active ALS tenant context must control the query.
   *
   * When a non-system tenant context is active, the tenant-isolation plugin scopes the
   * query to that tenant. When no tenant context is active (base/global users), the lookup
   * runs under an explicit system context — so strict-mode isolation does not reject the
   * context-less query — while an explicit base-role filter (`tenantId` unset) ensures a
   * base user cannot match, and be assigned, a role that only exists within some tenant.
   */
  async function findRolesByNames(
    roleNames: string[],
    fieldsToSelect: string | string[] | null = null,
  ): Promise<IRole[]> {
    try {
      const uniqueRoleNames = [
        ...new Set(roleNames.map((roleName) => roleName.trim()).filter(Boolean)),
      ];
      if (uniqueRoleNames.length === 0) {
        return [] as IRole[];
      }

      const Role = mongoose.models.Role;
      const nameFilter = {
        $or: uniqueRoleNames.map((roleName) => ({
          name: new RegExp(`^${escapeRegExp(roleName)}$`, 'i'),
        })),
      };

      const runQuery = (filter: Record<string, unknown>) => {
        let query = Role.find(filter);
        if (fieldsToSelect) {
          query = query.select(fieldsToSelect);
        }
        return query.lean<IRole[]>().exec();
      };

      const tenantId = getTenantId();
      if (tenantId && tenantId !== SYSTEM_TENANT_ID) {
        return await runQuery(nameFilter);
      }

      return await runAsSystem(() =>
        runQuery({ ...nameFilter, tenantId: { $in: [null, undefined] } }),
      );
    } catch (error) {
      throw new Error(`Failed to retrieve roles: ${(error as Error).message}`);
    }
  }

  /**
   * Update role values by name.
   */
  function overrideUpdate(permissions?: Record<string, Record<string, boolean>>) {
    const tenantId = getTenantId();
    if (!tenantId || tenantId === SYSTEM_TENANT_ID || !permissions) {
      return {};
    }
    const keys = Object.entries(permissions).flatMap(([type, block]) =>
      Object.keys(block).map((key) => `${type}.${key}`),
    );
    return keys.length ? { $addToSet: { permissionOverrides: { $each: keys } } } : {};
  }

  async function updateRoleByName(
    roleName: string,
    updates: Partial<IRole>,
    /** Only these keys become tenant overrides; omit it for edits that are not operator intent. */
    explicitPermissions?: Record<string, Record<string, boolean>>,
  ): Promise<IRole> {
    const cache = deps.getCache?.(CacheKeys.ROLES);
    try {
      const Role = mongoose.models.Role;
      const role = await Role.findOneAndUpdate(
        { name: roleName, ...basePartitionFilter() },
        { $set: updates, ...overrideUpdate(explicitPermissions) },
        { new: true },
      )
        .select('-__v')
        .lean()
        .exec();
      if (cache) {
        if (updates.name && updates.name !== roleName) {
          await Promise.all([
            cache.set(scopedCacheKey(roleName), null),
            cache.set(scopedCacheKey(updates.name), role),
          ]);
        } else {
          await cache.set(scopedCacheKey(roleName), role);
        }
      }
      return role as unknown as IRole;
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 11000) {
        const targetName = updates.name ?? roleName;
        throw new RoleConflictError(`Role "${targetName}" already exists`);
      }
      const updateError = new Error(
        `Failed to update role: ${(error as Error).message}`,
      ) as Error & {
        cause?: unknown;
      };
      updateError.cause = error;
      throw updateError;
    }
  }

  /**
   * Updates access permissions for a specific role and multiple permission types.
   */
  async function updateAccessPermissions(
    roleName: string,
    permissionsUpdate: Record<string, Record<string, boolean>>,
    roleData?: IRole,
  ): Promise<void> {
    if (await writeAccessPermissions(roleName, permissionsUpdate, roleData)) {
      return;
    }
    // The role read (cached or supplied) no longer exists: drop it and redo the edit once
    // against a fresh read instead of reporting success and caching the miss.
    await deps.getCache?.(CacheKeys.ROLES)?.set(scopedCacheKey(roleName), null);
    if (!(await writeAccessPermissions(roleName, permissionsUpdate))) {
      throw new Error(`Role '${roleName}' disappeared while its permissions were updated`);
    }
  }

  /** Returns false only when the write matched no stored role. */
  async function writeAccessPermissions(
    roleName: string,
    permissionsUpdate: Record<string, Record<string, boolean>>,
    roleData?: IRole,
  ): Promise<boolean> {
    const updates: Record<string, Record<string, boolean>> = {};
    for (const [permissionType, permissions] of Object.entries(permissionsUpdate)) {
      if (
        permissionsSchema.shape &&
        permissionsSchema.shape[permissionType as keyof typeof permissionsSchema.shape]
      ) {
        updates[permissionType] = removeNullishValues(permissions) as Record<string, boolean>;
      }
    }
    if (!Object.keys(updates).length) {
      return true;
    }

    try {
      const role = roleData ?? (await getRoleByName(roleName));
      if (!role) {
        return true;
      }

      const currentPermissions =
        ((role as unknown as Record<string, unknown>).permissions as Record<
          string,
          Record<string, boolean>
        >) || {};
      const updatedPermissions: Record<string, Record<string, boolean>> = { ...currentPermissions };
      let hasChanges = Object.keys(overrideUpdate(updates)).length > 0;

      const unsetFields: Record<string, number> = {};
      const permissionTypes = Object.keys(permissionsSchema.shape || {});
      for (const permType of permissionTypes) {
        if (
          (role as unknown as Record<string, unknown>)[permType] &&
          typeof (role as unknown as Record<string, unknown>)[permType] === 'object'
        ) {
          logger.info(
            `Migrating '${roleName}' role from old schema: found '${permType}' at top level`,
          );

          updatedPermissions[permType] = {
            ...updatedPermissions[permType],
            ...((role as unknown as Record<string, unknown>)[permType] as Record<string, boolean>),
          };

          unsetFields[permType] = 1;
          hasChanges = true;
        }
      }

      // Migrate legacy SHARED_GLOBAL → SHARE for PROMPTS and AGENTS.
      // SHARED_GLOBAL was removed in favour of SHARE in PR #11283. If the DB still has
      // SHARED_GLOBAL but not SHARE, inherit the value so sharing intent is preserved.
      const legacySharedGlobalTypes = ['PROMPTS', 'AGENTS'];
      for (const legacyPermType of legacySharedGlobalTypes) {
        const existingTypePerms = currentPermissions[legacyPermType];
        if (
          existingTypePerms &&
          'SHARED_GLOBAL' in existingTypePerms &&
          !('SHARE' in existingTypePerms) &&
          updates[legacyPermType] &&
          // Don't override an explicit SHARE value the caller already provided
          !('SHARE' in updates[legacyPermType])
        ) {
          const inheritedValue = existingTypePerms['SHARED_GLOBAL'];
          updates[legacyPermType]['SHARE'] = inheritedValue;
          logger.info(
            `Migrating '${roleName}' role ${legacyPermType}.SHARED_GLOBAL=${inheritedValue} → SHARE`,
          );
        }
      }

      for (const [permissionType, permissions] of Object.entries(updates)) {
        const currentTypePermissions = currentPermissions[permissionType] || {};
        updatedPermissions[permissionType] = { ...currentTypePermissions };

        for (const [permission, value] of Object.entries(permissions)) {
          if (currentTypePermissions[permission] !== value) {
            updatedPermissions[permissionType][permission] = value;
            hasChanges = true;
            logger.info(
              `Updating '${roleName}' role permission '${permissionType}' '${permission}' from ${currentTypePermissions[permission]} to: ${value}`,
            );
          }
        }
      }

      // Clean up orphaned SHARED_GLOBAL fields left in DB after the schema rename.
      // Since we $set the full permissions object, deleting from updatedPermissions
      // is sufficient to remove the field from MongoDB.
      for (const legacyPermType of legacySharedGlobalTypes) {
        const existingTypePerms = currentPermissions[legacyPermType];
        if (existingTypePerms && 'SHARED_GLOBAL' in existingTypePerms) {
          if (!updates[legacyPermType]) {
            // permType wasn't in the update payload so the migration block above didn't run.
            // Create a writable copy and handle the SHARED_GLOBAL → SHARE inheritance here
            // to avoid removing SHARED_GLOBAL without writing SHARE (data loss).
            updatedPermissions[legacyPermType] = { ...existingTypePerms };
            if (!('SHARE' in existingTypePerms)) {
              updatedPermissions[legacyPermType]['SHARE'] = existingTypePerms['SHARED_GLOBAL'];
              logger.info(
                `Migrating '${roleName}' role ${legacyPermType}.SHARED_GLOBAL=${existingTypePerms['SHARED_GLOBAL']} → SHARE`,
              );
            }
          }
          delete updatedPermissions[legacyPermType]['SHARED_GLOBAL'];
          hasChanges = true;
          logger.info(
            `Removed legacy SHARED_GLOBAL field from '${roleName}' role ${legacyPermType} permissions`,
          );
        }
      }

      if (hasChanges) {
        const Role = mongoose.models.Role;
        const updateObj = { permissions: updatedPermissions };

        if (Object.keys(unsetFields).length > 0) {
          logger.info(
            `Unsetting old schema fields for '${roleName}' role: ${Object.keys(unsetFields).join(', ')}`,
          );

          try {
            const { matchedCount } = await Role.updateOne(
              { name: roleName, ...basePartitionFilter() },
              {
                $set: updateObj,
                $unset: unsetFields,
                ...overrideUpdate(updates),
              },
            );
            if (!matchedCount) {
              return false;
            }

            const cache = deps.getCache?.(CacheKeys.ROLES);
            const updatedRole = await Role.findOne({
              name: roleName,
              ...basePartitionFilter(),
            })
              .select('-__v')
              .lean()
              .exec();
            if (cache) {
              await cache.set(scopedCacheKey(roleName), updatedRole);
            }

            logger.info(`Updated role '${roleName}' and removed old schema fields`);
          } catch (updateError) {
            logger.error(`Error during role migration update: ${(updateError as Error).message}`);
            throw updateError;
          }
        } else {
          const written = await updateRoleByName(
            roleName,
            updateObj as unknown as Partial<IRole>,
            updates,
          );
          if (!written) {
            return false;
          }
        }

        logger.info(`Updated '${roleName}' role permissions`);
      } else {
        logger.info(`No changes needed for '${roleName}' role permissions`);
      }
      return true;
    } catch (error) {
      logger.error(`Failed to update ${roleName} role permissions:`, error);
      throw error;
    }
  }

  /**
   * Migrates roles from old schema to new schema structure.
   */
  async function migrateRoleSchema(roleName?: string): Promise<number> {
    try {
      const Role = mongoose.models.Role;
      let roles;
      if (roleName) {
        const role = await Role.findOne({ name: roleName });
        roles = role ? [role] : [];
      } else {
        roles = await Role.find({});
      }

      logger.info(`Migrating ${roles.length} roles to new schema structure`);
      let migratedCount = 0;

      for (const role of roles) {
        const permissionTypes = Object.keys(permissionsSchema.shape || {});
        const unsetFields: Record<string, number> = {};
        let hasOldSchema = false;

        for (const permType of permissionTypes) {
          if (role[permType] && typeof role[permType] === 'object') {
            hasOldSchema = true;
            role.permissions = role.permissions || {};
            role.permissions[permType] = {
              ...role.permissions[permType],
              ...role[permType],
            };
            unsetFields[permType] = 1;
          }
        }

        if (hasOldSchema) {
          try {
            logger.info(`Migrating role '${role.name}' from old schema structure`);

            await Role.updateOne(
              { _id: role._id },
              {
                $set: { permissions: role.permissions },
                $unset: unsetFields,
              },
            );

            const cache = deps.getCache?.(CacheKeys.ROLES);
            if (cache) {
              const updatedRole = await Role.findById(role._id).lean().exec();
              await cache.set(scopedCacheKey(role.name), updatedRole);
            }

            migratedCount++;
            logger.info(`Migrated role '${role.name}'`);
          } catch (error) {
            logger.error(`Failed to migrate role '${role.name}': ${(error as Error).message}`);
          }
        }
      }

      logger.info(`Migration complete: ${migratedCount} roles migrated`);
      return migratedCount;
    } catch (error) {
      logger.error(`Role schema migration failed: ${(error as Error).message}`);
      throw error;
    }
  }

  /** Rejects names that match system roles. */
  async function createRoleByName(roleData: Partial<IRole>): Promise<IRole> {
    const { name } = roleData;
    if (!name || typeof name !== 'string' || !name.trim()) {
      throw new Error('Role name is required');
    }
    const trimmed = name.trim();
    if (isSystemRoleName(trimmed)) {
      throw new RoleConflictError(`Cannot create role with reserved system name: ${name}`);
    }
    const Role = mongoose.models.Role;
    const existing = await Role.findOne({ name: trimmed, ...basePartitionFilter() }).lean();
    if (existing) {
      throw new RoleConflictError(`Role "${trimmed}" already exists`);
    }
    let role;
    try {
      role = await new Role({ ...roleData, name: trimmed }).save();
    } catch (err) {
      /**
       * The compound unique index `{ name: 1, tenantId: 1 }` on the role schema
       * (roleSchema.index in schema/role.ts) triggers error 11000 when a concurrent
       * request races past the findOne check above. This catch converts it into
       * the same user-facing message as the application-level duplicate check.
       */
      if (err && typeof err === 'object' && 'code' in err && err.code === 11000) {
        throw new RoleConflictError(`Role "${trimmed}" already exists`);
      }
      throw err;
    }
    try {
      const cache = deps.getCache?.(CacheKeys.ROLES);
      if (cache) {
        await cache.set(scopedCacheKey(role.name), role.toObject());
      }
    } catch (cacheError) {
      logger.error(`[createRoleByName] cache set failed for "${role.name}":`, cacheError);
    }
    return role.toObject() as IRole;
  }

  /**
   * Guards against deleting system roles. Reassigns affected users back to USER.
   *
   * No existence pre-check is performed: for a nonexistent role the `updateMany`
   * is a harmless no-op and `findOneAndDelete` returns null. This makes the
   * function idempotent — a retry after a partial failure will still clean up
   * orphaned user references and cache entries.
   *
   * Without a MongoDB transaction the two writes are non-atomic — if the delete
   * fails after the reassignment, users will already have been moved to USER
   * while the role document still exists. Recovery requires the caller to retry
   * the delete call, which will succeed since the `updateMany` is a no-op on
   * the second pass.
   */
  async function deleteRoleByName(roleName: string): Promise<IRole | null> {
    if (isSystemRoleName(roleName)) {
      throw new Error(`Cannot delete system role: ${roleName}`);
    }
    const Role = mongoose.models.Role;
    const User = mongoose.models.User as Model<IUser>;
    const affectedUserIds = await findUserIdsByRole(roleName);
    // Base users carry no tenantId, so the same filter keeps another tenant's members in place.
    const partition = basePartitionFilter();
    await User.updateMany({ role: roleName, ...partition }, { $set: { role: SystemRoles.USER } });
    await invalidateAuthUserDocCache(affectedUserIds);
    const deleted = await Role.findOneAndDelete({ name: roleName, ...partition }).lean();
    try {
      const cache = deps.getCache?.(CacheKeys.ROLES);
      if (cache) {
        // Setting null evicts the stale document. getRoleByName treats falsy cached
        // values as a miss and falls through to the DB, so this does not provide
        // negative caching — it only prevents serving the pre-deletion document.
        await cache.set(scopedCacheKey(roleName), null);
      }
    } catch (cacheError) {
      logger.error(`[deleteRoleByName] cache invalidation failed for "${roleName}":`, cacheError);
    }
    return deleted as IRole | null;
  }

  async function updateUsersByRole(oldRole: string, newRole: string): Promise<void> {
    const User = mongoose.models.User as Model<IUser>;
    const affectedUserIds = await findUserIdsByRole(oldRole);
    await User.updateMany({ role: oldRole, ...basePartitionFilter() }, { $set: { role: newRole } });
    await invalidateAuthUserDocCache(affectedUserIds);
  }

  async function findUserIdsByRole(roleName: string): Promise<string[]> {
    const User = mongoose.models.User as Model<IUser>;
    const users = await User.find({ role: roleName, ...basePartitionFilter() })
      .select('_id')
      .lean();
    return users.map((u) => u._id.toString());
  }

  async function updateUsersRoleByIds(userIds: string[], newRole: string): Promise<void> {
    if (userIds.length === 0) {
      return;
    }
    const User = mongoose.models.User as Model<IUser>;
    await User.updateMany({ _id: { $in: userIds } }, { $set: { role: newRole } });
    await invalidateAuthUserDocCache(userIds);
  }

  async function invalidateAuthUserDocCache(userIds: string[]): Promise<void> {
    if (!isAuthUserDocCacheEnabled() || userIds.length === 0) {
      return;
    }
    const cache = deps.getCache?.(CacheKeys.AUTH_USER_DOC);
    if (!cache?.get || !cache?.delete) {
      return;
    }
    try {
      const uniqueUserIds = [...new Set(userIds.map((userId) => userId.toString()))];
      await Promise.all(
        uniqueUserIds.map(async (userId) => {
          const indexKey = `${AUTH_USER_DOC_BY_ID_PREFIX}:${userId}`;
          const cachedKeys = await cache.get(indexKey);
          if (Array.isArray(cachedKeys)) {
            await Promise.all(
              cachedKeys.map((key) => (typeof key === 'string' ? cache.delete?.(key) : undefined)),
            );
          }
          await cache.delete?.(indexKey);
        }),
      );
    } catch (cacheError) {
      logger.error('[roleMethods] auth user doc cache invalidation failed:', cacheError);
    }
  }

  async function listUsersByRole(
    roleName: string,
    options?: { limit?: number; offset?: number },
  ): Promise<IUser[]> {
    const User = mongoose.models.User as Model<IUser>;
    const limit = options?.limit ?? 50;
    const offset = options?.offset ?? 0;
    return await User.find({ role: roleName })
      .select('_id name email avatar')
      .sort({ _id: 1 })
      .skip(offset)
      .limit(limit)
      .lean<IUser[]>();
  }

  /**
   * Counts a role's members. A `tenantId` (`null` for the base) counts that partition only, as
   * the last-admin guard needs; without it the count matches `listUsersByRole`, which still
   * spans tenants when no context is active.
   */
  async function countUsersByRole(
    roleName: string,
    options?: { tenantId?: string | null },
  ): Promise<number> {
    const User = mongoose.models.User as Model<IUser>;
    const partition =
      options && 'tenantId' in options ? { tenantId: options.tenantId ?? null } : {};
    return await User.countDocuments({ role: roleName, ...partition });
  }

  return {
    getInterfaceRolePolicy: policy.getInterfaceRolePolicy,
    setInitialRolePolicy: policy.setInitialRolePolicy,
    getBootRolePolicy: policy.getBootRolePolicy,
    reconcileRolePolicy: policy.reconcileRolePolicy,
    applyInterfaceRolePolicy: policy.applyInterfaceRolePolicy,
    listRoles,
    countRoles,
    initializeRoles,
    ensureRolesForTenant,
    getRoleByName,
    findRolesByNames,
    updateRoleByName,
    updateAccessPermissions,
    migrateRoleSchema,
    createRoleByName,
    deleteRoleByName,
    updateUsersByRole,
    findUserIdsByRole,
    updateUsersRoleByIds,
    listUsersByRole,
    countUsersByRole,
  };
}

export type RoleMethods = ReturnType<typeof createRoleMethods>;
