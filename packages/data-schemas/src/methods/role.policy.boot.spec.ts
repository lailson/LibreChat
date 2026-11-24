import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { roleDefaults, SystemRoles } from 'librechat-data-provider';
import type { UpdateQuery } from 'mongoose';
import { _resetStrictCache } from '~/models/plugins/tenantIsolation';
import { runAsSystem, tenantStorage } from '~/config/tenantContext';
import { createRoleMethods } from './role';
import { createModels } from '~/models';
import logger from '~/config/winston';

/** Committee round 2: boot isolation, provenance and fail-closed global role recreation. */
describe('tenant interface policy at boot', () => {
  let server: MongoMemoryServer;
  let methods: ReturnType<typeof createRoleMethods>;
  const roles = () => mongoose.connection.db!.collection('roles');
  const users = () => mongoose.connection.db!.collection('users');
  const read = (tenantId: string | null, name = 'USER') => roles().findOne({ tenantId, name });
  const policy = (runCode = false) =>
    Object.fromEntries(
      [SystemRoles.ADMIN, SystemRoles.USER].map((name) => [
        name,
        { ...roleDefaults[name].permissions, RUN_CODE: { USE: runCode } },
      ]),
    );

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    await mongoose.models.Role.init();
  }, 60_000);
  beforeEach(async () => {
    delete process.env.TENANT_ISOLATION_STRICT;
    _resetStrictCache();
    methods = createRoleMethods(mongoose);
    await roles().deleteMany({});
    await users().deleteMany({});
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    delete process.env.TENANT_ISOLATION_STRICT;
    _resetStrictCache();
    await mongoose.disconnect();
    await server.stop();
  });

  it('isolates a tenant whose edit keeps racing: retries once, logs, and updates the others', async () => {
    await methods.applyInterfaceRolePolicy(policy(true), policy(true));
    await methods.ensureRolesForTenant('a');
    await methods.ensureRolesForTenant('b');
    const Role = mongoose.models.Role;
    const original = Role.updateOne.bind(Role);
    const attempts = jest.fn();
    jest.spyOn(Role, 'updateOne').mockImplementation(((
      filter: { tenantId?: string },
      update: UpdateQuery<unknown>,
    ) => {
      if (filter?.tenantId === 'a') {
        attempts();
        return Promise.resolve({ matchedCount: 0 });
      }
      return original(filter, update);
    }) as typeof Role.updateOne);
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);

    await expect(methods.applyInterfaceRolePolicy(policy(false), policy(false))).resolves.toEqual({
      tenants: 2,
      failed: [{ tenantId: 'a', role: expect.any(String), code: 'ROLE_POLICY_CONFLICT' }],
    });

    expect(attempts).toHaveBeenCalledTimes(2);
    expect((await read('b'))?.permissions.RUN_CODE.USE).toBe(false);
    expect((await read('a'))?.permissions.RUN_CODE.USE).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('concurrent'),
      expect.objectContaining({ tenantId: 'a', role: expect.any(String), key: 'RUN_CODE.USE' }),
    );
  });

  it('isolates any tenant failure: logs tenant and role, reports it, and updates the others', async () => {
    await methods.applyInterfaceRolePolicy(policy(true), policy(true));
    await methods.ensureRolesForTenant('a');
    await methods.ensureRolesForTenant('b');
    // A corrupted document: the permission block is a string, so the leaf write is rejected.
    await roles().updateOne(
      { tenantId: 'a', name: 'USER' },
      { $set: { 'permissions.RUN_CODE': 'x' } },
    );
    const error = jest.spyOn(logger, 'error').mockImplementation(() => logger);

    const report = await methods.applyInterfaceRolePolicy(policy(false), policy(false));

    expect(report).toEqual({
      tenants: 2,
      failed: [{ tenantId: 'a', role: 'USER', code: 'ROLE_POLICY_TENANT_FAILED' }],
    });
    expect(error).toHaveBeenCalledWith('[rolePolicy] Skipped tenant role policy after an error', {
      tenantId: 'a',
      role: 'USER',
      code: 'ROLE_POLICY_TENANT_FAILED',
      error: 'MongoServerError',
    });
    expect((await read('b'))?.permissions.RUN_CODE.USE).toBe(false);
  });

  it('still aborts boot when the database itself is unreachable', async () => {
    await methods.applyInterfaceRolePolicy(policy(true), policy(true));
    await methods.ensureRolesForTenant('a');
    await methods.ensureRolesForTenant('b');
    const Role = mongoose.models.Role;
    const original = Role.updateOne.bind(Role);
    jest
      .spyOn(Role, 'updateOne')
      .mockImplementation(((filter: { tenantId?: string }, update: UpdateQuery<unknown>) =>
        filter?.tenantId === 'a'
          ? Promise.reject(new mongoose.mongo.MongoNetworkError('connection lost'))
          : original(filter, update)) as typeof Role.updateOne);
    await expect(methods.applyInterfaceRolePolicy(policy(false), policy(false))).rejects.toThrow(
      'connection lost',
    );
    expect((await read('b'))?.permissions.RUN_CODE.USE).toBe(false);
  });

  it('merges global role permissions by key and keeps leaves outside the policy', async () => {
    await roles().insertOne({
      name: 'USER',
      tenantId: null,
      permissions: {
        ...roleDefaults.USER.permissions,
        RUN_CODE: { USE: true, LEGACY_FLAG: true },
        LEGACY_TYPE: { USE: true },
      },
    });
    await methods.applyInterfaceRolePolicy(policy(false), policy(false));
    const role = await read(null);
    expect(role?.permissions.RUN_CODE).toEqual({ USE: false, LEGACY_FLAG: true });
    expect(role?.permissions.LEGACY_TYPE).toEqual({ USE: true });
    expect(role?.inheritedPermissions.RUN_CODE.USE).toBe(false);
  });

  it('keeps a tenant denial override when boot policy grants the key', async () => {
    await methods.applyInterfaceRolePolicy(policy(false), policy(false));
    await methods.ensureRolesForTenant('a');
    await tenantStorage.run({ tenantId: 'a' }, () =>
      methods.updateAccessPermissions('USER', { WEB_SEARCH: { USE: false } }),
    );
    const next = policy(true);
    next.USER.WEB_SEARCH = { USE: true };
    await methods.applyInterfaceRolePolicy(next, next);
    expect((await read('a'))?.permissions.WEB_SEARCH.USE).toBe(false);
    expect((await read('a'))?.permissions.RUN_CODE.USE).toBe(true);
  });

  describe('global role recreation after G1', () => {
    const stampTenant = async () => {
      await roles().insertMany([
        { ...roleDefaults.USER, tenantId: 'a' },
        { ...roleDefaults.ADMIN, tenantId: 'a' },
      ]);
    };

    it('does not create a global role from a context-less lookup', async () => {
      await stampTenant();
      expect(await methods.getRoleByName('USER')).toBeNull();
      expect(await runAsSystem(() => methods.getRoleByName('ADMIN'))).toBeNull();
      expect(await roles().countDocuments({ tenantId: null })).toBe(0);
    });

    it('rejects a context-less lookup in strict mode before touching the database', async () => {
      process.env.TENANT_ISOLATION_STRICT = 'true';
      _resetStrictCache();
      await stampTenant();
      await expect(methods.getRoleByName('USER')).rejects.toThrow();
      expect(await roles().countDocuments({ tenantId: null })).toBe(0);
    });

    it('never returns another tenant role to a context-less lookup', async () => {
      await roles().insertOne({ ...roleDefaults.USER, tenantId: 'a', description: 'tenant a' });
      expect(await methods.getRoleByName('USER')).toBeNull();
    });

    it('seed does not resurrect globals while a tenant role partition is empty', async () => {
      await users().insertOne({ email: 'x@example.invalid', tenantId: 'a' });
      await runAsSystem(() => methods.initializeRoles());
      expect(await roles().countDocuments({ tenantId: null })).toBe(0);
    });

    it('seed ignores system-partition roles when deciding whether G1 ran', async () => {
      await roles().insertOne({ ...roleDefaults.USER, tenantId: '__SYSTEM__' });
      await runAsSystem(() => methods.initializeRoles());
      expect(await roles().countDocuments({ tenantId: null })).toBe(2);
    });

    it('a fresh install still creates its base roles lazily', async () => {
      expect((await runAsSystem(() => methods.getRoleByName('USER')))?.name).toBe('USER');
      expect(await roles().countDocuments({ tenantId: null })).toBe(1);
    });
  });

  it('fills missing tenant role keys from the policy and records their provenance', async () => {
    methods.setInitialRolePolicy(policy(false));
    const { RUN_CODE: _omitted, ...rest } = roleDefaults.USER.permissions;
    await roles().insertOne({ name: 'USER', tenantId: 'a', permissions: rest });
    await methods.ensureRolesForTenant('a');
    const role = await read('a');
    expect(role?.permissions.RUN_CODE.USE).toBe(false);
    expect(role?.inheritedPermissions.RUN_CODE.USE).toBe(false);
    methods.setInitialRolePolicy(policy(true));
    await methods.applyInterfaceRolePolicy(policy(true), policy(true));
    expect((await read('a'))?.permissions.RUN_CODE.USE).toBe(true);
  });

  it('records overrides only for keys a caller declares explicit', async () => {
    await methods.applyInterfaceRolePolicy(policy(false), policy(false));
    await methods.ensureRolesForTenant('a');
    await tenantStorage.run({ tenantId: 'a' }, async () => {
      const role = await methods.getRoleByName('USER');
      await methods.updateRoleByName('USER', { permissions: role.permissions });
      await methods.updateRoleByName('USER', { description: 'renamed' });
    });
    expect((await read('a'))?.permissionOverrides).toBeUndefined();
  });

  it('a global role API edit survives boot unless YAML configures that key', async () => {
    await runAsSystem(() => methods.initializeRoles());
    await runAsSystem(() =>
      methods.updateAccessPermissions('USER', { WEB_SEARCH: { USE: false } }),
    );
    const base = await methods.getInterfaceRolePolicy();
    expect(base.USER?.WEB_SEARCH.USE).toBe(false);
    await methods.applyInterfaceRolePolicy(base, base);
    expect((await read(null))?.permissions.WEB_SEARCH.USE).toBe(false);
    expect((await read(null))?.permissionOverrides).toBeUndefined();
    // A YAML-configured key is part of the policy and wins over the base role edit.
    await methods.applyInterfaceRolePolicy(
      {
        ...base,
        USER: { ...base.USER, WEB_SEARCH: { USE: true } },
      },
      { USER: { WEB_SEARCH: { USE: true } } },
    );
    expect((await read(null))?.permissions.WEB_SEARCH.USE).toBe(true);
  });

  it('exposes the policy recorded by boot on base roles, or null once no base role remains', async () => {
    expect(await methods.getBootRolePolicy()).toBeNull();
    await runAsSystem(() => methods.initializeRoles());
    expect(await methods.getBootRolePolicy()).toEqual({
      source: 'base',
      policy: { USER: {}, ADMIN: {} },
    });
    await methods.applyInterfaceRolePolicy(policy(false), policy(false));
    expect((await methods.getBootRolePolicy())?.policy.USER?.RUN_CODE.USE).toBe(false);
  });

  it('after G1 exposes the tenant keys still following the policy, never overrides or divergences', async () => {
    await methods.applyInterfaceRolePolicy(policy(false), policy(false));
    await methods.ensureRolesForTenant('a');
    await roles().deleteMany({ tenantId: null });
    await tenantStorage.run({ tenantId: 'a' }, () =>
      methods.updateAccessPermissions('USER', { WEB_SEARCH: { USE: false } }),
    );
    await roles().updateOne(
      { tenantId: 'a', name: 'USER' },
      { $set: { 'permissions.BOOKMARKS.USE': false } },
    );
    const recorded = await methods.getBootRolePolicy('a');
    expect(recorded?.source).toBe('tenant');
    expect(recorded?.policy.USER?.RUN_CODE.USE).toBe(false);
    expect(recorded?.policy.USER?.WEB_SEARCH?.USE).toBeUndefined();
    expect(recorded?.policy.USER?.BOOKMARKS?.USE).toBeUndefined();
    expect(await methods.getBootRolePolicy('unknown')).toEqual({ source: 'tenant', policy: {} });
  });

  it('records base provenance only for keys the YAML configures and clears stale provenance', async () => {
    await runAsSystem(() => methods.initializeRoles());
    await roles().updateOne(
      { tenantId: null, name: 'USER' },
      { $set: { 'inheritedPermissions.BOOKMARKS.USE': true, 'permissions.RUN_CODE.USE': false } },
    );
    const configured = {
      USER: { WEB_SEARCH: { USE: false } },
      ADMIN: { WEB_SEARCH: { USE: false } },
    };
    const full = policy(false);
    full.USER.WEB_SEARCH = { USE: false };
    full.ADMIN.WEB_SEARCH = { USE: false };
    await methods.applyInterfaceRolePolicy(full, configured);
    const role = await read(null);
    expect(role?.permissions.RUN_CODE.USE).toBe(false);
    expect(role?.permissions.WEB_SEARCH.USE).toBe(false);
    expect(role?.inheritedPermissions).toEqual({ WEB_SEARCH: { USE: false } });
  });

  it('rejects configured keys that the policy does not carry with the same value', async () => {
    await expect(
      methods.applyInterfaceRolePolicy(policy(false), { USER: { RUN_CODE: { USE: true } } }),
    ).rejects.toThrow('Invalid interface role policy');
  });

  it('a tenant role created lazily by another methods instance uses the policy loaded at boot', async () => {
    await methods.applyInterfaceRolePolicy(policy(false), policy(false));
    await roles().deleteMany({ tenantId: null });
    const other = createRoleMethods(mongoose);
    const role = await tenantStorage.run({ tenantId: 'lazy' }, () => other.getRoleByName('USER'));
    expect(role.permissions.RUN_CODE?.USE).toBe(false);
    expect((await read('lazy'))?.inheritedPermissions.RUN_CODE.USE).toBe(false);
  });

  it('fails closed instead of using code defaults when no policy was loaded after G1', async () => {
    const isolated = new mongoose.Mongoose();
    await isolated.connect(server.getUri(), { dbName: 'lazy-fail-closed' });
    try {
      createModels(isolated);
      const fresh = createRoleMethods(isolated);
      await expect(
        tenantStorage.run({ tenantId: 'lazy' }, () => fresh.getRoleByName('USER')),
      ).rejects.toThrow('policy');
      await expect(fresh.ensureRolesForTenant('lazy')).rejects.toThrow('policy');
      expect(await isolated.connection.db!.collection('roles').countDocuments({})).toBe(0);
    } finally {
      await isolated.connection.dropDatabase();
      await isolated.disconnect();
    }
  });
});
