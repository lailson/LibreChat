import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { roleDefaults, SystemRoles } from 'librechat-data-provider';
import { _resetStrictCache } from '~/models/plugins/tenantIsolation';
import { runAsSystem, tenantStorage } from '~/config/tenantContext';
import { createRoleMethods } from './role';
import { createModels } from '~/models';
import roleSchema from '~/schema/role';

describe('tenant interface policy', () => {
  let server: MongoMemoryServer;
  let methods: ReturnType<typeof createRoleMethods>;
  let raceOverride = false;
  const roles = () => mongoose.connection.db!.collection('roles');
  const read = (tenantId: string | null, name = 'USER') => roles().findOne({ tenantId, name });
  const policy = () =>
    Object.fromEntries(
      [SystemRoles.ADMIN, SystemRoles.USER].map((name) => [
        name,
        {
          ...roleDefaults[name].permissions,
          RUN_CODE: { USE: false },
        },
      ]),
    );

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    roleSchema.pre('updateOne', async function () {
      const update = this.getUpdate();
      if (
        raceOverride &&
        !Array.isArray(update) &&
        update?.$set?.['permissions.RUN_CODE.USE'] !== undefined
      ) {
        raceOverride = false;
        await roles().updateOne(
          { name: 'USER', tenantId: 'a' },
          {
            $addToSet: { permissionOverrides: 'RUN_CODE.USE' },
          },
        );
      }
    });
    createModels(mongoose);
    await mongoose.models.Role.init();
  }, 60_000);
  beforeEach(async () => {
    process.env.TENANT_ISOLATION_STRICT = 'true';
    _resetStrictCache();
    methods = createRoleMethods(mongoose);
    raceOverride = false;
    await roles().deleteMany({});
  });
  afterAll(async () => {
    delete process.env.TENANT_ISOLATION_STRICT;
    _resetStrictCache();
    await mongoose.disconnect();
    await server.stop();
  });

  const all = [SystemRoles.ADMIN, SystemRoles.USER].flatMap((name) =>
    Object.entries(policy()[name]).flatMap(([type, block]) =>
      Object.keys(block).map((key) => `${name}.${type}.${key}`),
    ),
  );

  it('reports ambiguous legacy keys without writing and requires confirmation', async () => {
    await roles().insertMany(
      ['a', 'b'].map((tenantId) => ({
        ...roleDefaults.USER,
        tenantId,
      })),
    );
    const before = await roles().find({}).toArray();
    const report = await methods.reconcileRolePolicy('a', policy());
    expect(report).toContainEqual(
      expect.objectContaining({
        role: 'USER',
        key: 'RUN_CODE.USE',
        ambiguous: true,
        applied: false,
      }),
    );
    expect(await roles().find({}).toArray()).toEqual(before);
    await methods.reconcileRolePolicy('a', policy(), { dryRun: false });
    expect((await read('a'))?.permissions.RUN_CODE.USE).toBe(true);
    await methods.reconcileRolePolicy('a', policy(), { dryRun: false, approved: all });
    expect((await read('a'))?.permissions.RUN_CODE.USE).toBe(false);
    expect(await read('b')).toEqual(before[1]);
    expect(
      await methods.reconcileRolePolicy('a', policy(), { dryRun: false, approved: all }),
    ).toEqual([]);
  });

  it('preserves legacy divergence, explicit same-default edits and custom roles', async () => {
    await roles().insertMany([
      {
        ...roleDefaults.USER,
        tenantId: 'a',
        permissions: {
          ...roleDefaults.USER.permissions,
          WEB_SEARCH: { USE: false },
        },
      },
      { name: 'Custom private name', tenantId: 'a', permissions: { RUN_CODE: { USE: true } } },
    ]);
    await tenantStorage.run({ tenantId: 'a' }, () =>
      methods.updateAccessPermissions('USER', { RUN_CODE: { USE: true } }),
    );
    await methods.reconcileRolePolicy('a', policy(), { dryRun: false, approved: all });
    expect((await read('a'))?.permissions.RUN_CODE.USE).toBe(true);
    expect((await read('a'))?.permissions.WEB_SEARCH.USE).toBe(false);
    expect((await read('a', 'Custom private name'))?.permissions.RUN_CODE.USE).toBe(true);
  });

  it('new roles inherit the policy and follow subsequent policy changes', async () => {
    await methods.applyInterfaceRolePolicy(policy(), policy());
    await methods.ensureRolesForTenant('a');
    await tenantStorage.run({ tenantId: 'b' }, () => methods.getRoleByName('USER'));
    expect((await read('a'))?.permissions.RUN_CODE.USE).toBe(false);
    expect((await read('b'))?.permissions.RUN_CODE.USE).toBe(false);
    const next = policy();
    next.USER.RUN_CODE.USE = true;
    await methods.applyInterfaceRolePolicy(next, next);
    expect((await read('a'))?.permissions.RUN_CODE.USE).toBe(true);
    expect((await read('b'))?.permissions.RUN_CODE.USE).toBe(true);
  });

  it('adopts unchanged defaults only with confirmation so later policy changes propagate', async () => {
    await roles().insertOne({ ...roleDefaults.USER, tenantId: 'a' });
    const initial = { USER: roleDefaults.USER.permissions };
    await methods.reconcileRolePolicy('a', initial, {
      dryRun: false,
      approved: ['USER.RUN_CODE.USE'],
    });
    await methods.applyInterfaceRolePolicy(policy(), policy());
    expect((await read('a'))?.permissions.RUN_CODE.USE).toBe(false);
  });

  it('records only submitted override keys for legacy permission-block updates', async () => {
    await methods.applyInterfaceRolePolicy(policy(), policy());
    await methods.ensureRolesForTenant('a');
    await tenantStorage.run({ tenantId: 'a' }, async () => {
      const role = await methods.getRoleByName('USER');
      await methods.updateRoleByName(
        'USER',
        {
          permissions: {
            ...role.permissions,
            WEB_SEARCH: { USE: true },
          },
        },
        { WEB_SEARCH: { USE: true } },
      );
    });
    const next = policy();
    next.USER.RUN_CODE.USE = true;
    next.USER.WEB_SEARCH = { USE: false };
    await methods.applyInterfaceRolePolicy(next, next);
    expect((await read('a'))?.permissions.WEB_SEARCH.USE).toBe(true);
    expect((await read('a'))?.permissions.RUN_CODE.USE).toBe(true);
    expect((await read('a'))?.permissionOverrides).toEqual(['WEB_SEARCH.USE']);
  });

  it('rejects invalid tenants and never copies non-interface fields', async () => {
    await expect(methods.reconcileRolePolicy('__SYSTEM__', policy())).rejects.toThrow();
    await methods.applyInterfaceRolePolicy(
      {
        USER: {
          ...policy().USER,
          BILLING: { ADMIN: true },
        },
      },
      { USER: policy().USER },
    );
    await methods.ensureRolesForTenant('a');
    expect((await read('a'))?.permissions.BILLING).toBeUndefined();
    await expect(
      methods.applyInterfaceRolePolicy({ USER: { RUN_CODE: { USE: 'invalid' as never } } }, {}),
    ).rejects.toThrow('Invalid interface role policy');
  });

  it('uses only the base partition and fills missing policy leaves from defaults', async () => {
    await roles().insertMany([
      { name: 'USER', permissions: { RUN_CODE: { USE: false } } },
      { name: 'USER', tenantId: 'foreign', permissions: { RUN_CODE: { USE: true } } },
    ]);
    const base = await methods.getInterfaceRolePolicy();
    expect(base.USER?.RUN_CODE.USE).toBe(false);
    expect(base.ADMIN?.RUN_CODE.USE).toBe(true);
    expect(base.USER?.WEB_SEARCH.USE).toBe(roleDefaults.USER.permissions.WEB_SEARCH.USE);
    await methods.ensureRolesForTenant('a');
    expect((await read('a'))?.permissions.RUN_CODE.USE).toBe(false);
  });

  it('fails on a concurrent explicit override instead of overwriting it', async () => {
    await roles().insertOne({ ...roleDefaults.USER, tenantId: 'a' });
    raceOverride = true;
    await expect(
      methods.reconcileRolePolicy(
        'a',
        { USER: { RUN_CODE: { USE: false } } },
        { dryRun: false, approved: ['USER.RUN_CODE.USE'] },
      ),
    ).rejects.toThrow('concurrently');
    expect((await read('a'))?.permissions.RUN_CODE.USE).toBe(true);
  });

  it('retries cache eviction even when a previous write already applied the policy', async () => {
    await roles().insertOne({ ...roleDefaults.USER, tenantId: 'a' });
    const cache = {
      get: jest.fn(),
      set: jest.fn().mockRejectedValueOnce(new Error('cache unavailable')),
    };
    const cached = createRoleMethods(mongoose, { getCache: () => cache });
    const options = { dryRun: false, approved: all };
    await expect(cached.reconcileRolePolicy('a', policy(), options)).rejects.toThrow(
      'cache unavailable',
    );
    expect((await read('a'))?.permissions.RUN_CODE.USE).toBe(false);
    expect(await cached.reconcileRolePolicy('a', policy(), options)).toEqual([]);
    expect(cache.set).toHaveBeenCalledTimes(2);
  });

  it('seed then G1 tenant stamping then seed again never recreates global roles', async () => {
    await runAsSystem(() => methods.initializeRoles());
    await methods.applyInterfaceRolePolicy(policy(), policy());
    // G1 uses this raw, explicitly fenced update for the roles collection.
    await roles().updateMany({ tenantId: null }, { $set: { tenantId: 'a' } });
    methods = createRoleMethods(mongoose);
    await runAsSystem(() => methods.initializeRoles());
    await methods.applyInterfaceRolePolicy(policy(), policy());
    expect(await roles().countDocuments({ tenantId: null })).toBe(0);
    expect(await roles().countDocuments({ tenantId: 'a' })).toBe(2);
    expect((await read('a'))?.permissions.RUN_CODE.USE).toBe(false);
    expect((await read('a', 'ADMIN'))?.permissions.RUN_CODE.USE).toBe(false);
  });

  it('approves adoption key by key and lists adoptions separately from differences', async () => {
    await roles().insertMany(
      ['a', 'b'].map((tenantId) => ({
        ...roleDefaults.USER,
        tenantId,
        permissions: { ...roleDefaults.USER.permissions, WEB_SEARCH: { USE: true } },
      })),
    );
    const target = {
      USER: { RUN_CODE: { USE: false }, WEB_SEARCH: { USE: false }, BOOKMARKS: { USE: true } },
    };
    const preview = await methods.reconcileRolePolicy('a', target);
    expect(preview).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'RUN_CODE.USE', ambiguous: true, adoption: false }),
        expect.objectContaining({ key: 'WEB_SEARCH.USE', ambiguous: true, adoption: false }),
        expect.objectContaining({
          key: 'BOOKMARKS.USE',
          before: true,
          after: true,
          adoption: true,
        }),
      ]),
    );
    const report = await methods.reconcileRolePolicy('a', target, {
      dryRun: false,
      approved: ['USER.RUN_CODE.USE', 'USER.BOOKMARKS.USE'],
    });
    expect(
      report
        .filter((change) => change.applied)
        .map((change) => change.key)
        .sort(),
    ).toEqual(['BOOKMARKS.USE', 'RUN_CODE.USE']);
    const role = await read('a');
    // An explicit admin denial equal to the default stays untouched unless it is approved.
    expect(role?.permissions.WEB_SEARCH.USE).toBe(true);
    expect(role?.permissions.RUN_CODE.USE).toBe(false);
    expect(role?.inheritedPermissions.BOOKMARKS.USE).toBe(true);
    expect(role?.inheritedPermissions.WEB_SEARCH).toBeUndefined();
    // Only the targeted tenant changes, and a second execute applies nothing.
    expect((await read('b'))?.inheritedPermissions).toBeUndefined();
    const again = await methods.reconcileRolePolicy('a', target, {
      dryRun: false,
      approved: ['USER.RUN_CODE.USE', 'USER.BOOKMARKS.USE'],
    });
    expect(again.filter((change) => change.applied)).toEqual([]);
    expect(again.filter((change) => !change.adoption && !change.ambiguous)).toEqual([]);
  });
});
