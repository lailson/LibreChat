import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { roleDefaults, SystemRoles } from 'librechat-data-provider';
import { getTenantId, runAsSystem, tenantStorage } from '~/config/tenantContext';
import { _resetStrictCache } from '~/models/plugins/tenantIsolation';
import { createRoleMethods } from './role';
import { createModels } from '~/models';
import logger from '~/config/winston';

/** #515: replicas racing to create a tenant's roles, and what a new tenant inherits. */
describe('tenant role creation', () => {
  let server: MongoMemoryServer;
  let methods: ReturnType<typeof createRoleMethods>;
  const roles = () => mongoose.connection.db!.collection('roles');
  const read = (tenantId: string | null, name = 'USER') => roles().findOne({ tenantId, name });
  const basePolicy = () =>
    Object.fromEntries(
      [SystemRoles.ADMIN, SystemRoles.USER].map((name) => [name, roleDefaults[name].permissions]),
    );

  beforeAll(async () => {
    delete process.env.TENANT_ISOLATION_STRICT;
    _resetStrictCache();
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    await mongoose.models.Role.init();
  }, 60_000);
  beforeEach(async () => {
    methods = createRoleMethods(mongoose);
    await roles().deleteMany({});
    await methods.applyInterfaceRolePolicy(basePolicy(), basePolicy());
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  /** Lets another replica insert the same role between this replica's read and its save. */
  const loseNextCreate = (tenantId: string) => {
    const Role = mongoose.models.Role;
    const save = Role.prototype.save;
    let raced = false;
    jest.spyOn(Role.prototype, 'save').mockImplementation(async function (
      this: InstanceType<typeof Role>,
      ...args: unknown[]
    ) {
      // The isolation plugin stamps tenantId in a later save hook, so read the context too.
      if (!raced && this.isNew && (this.get('tenantId') ?? getTenantId()) === tenantId) {
        raced = true;
        await roles().insertOne({
          name: this.get('name'),
          tenantId,
          description: 'other replica',
          permissions: this.toObject().permissions,
        });
      }
      return save.apply(this, args);
    });
    return () => raced;
  };

  it('treats a duplicate key from another replica as created and rereads it', async () => {
    const raced = loseNextCreate('a');
    await expect(methods.ensureRolesForTenant('a')).resolves.toBeUndefined();
    expect(raced()).toBe(true);
    expect(await roles().countDocuments({ tenantId: 'a' })).toBe(2);
    const winner = await read('a', 'ADMIN');
    expect(winner?.description).toBe('other replica');
    expect(winner?.permissions).toEqual(roleDefaults.ADMIN.permissions);
  });

  it('returns the role another replica created during a lazy tenant lookup', async () => {
    const raced = loseNextCreate('a');
    const role = await tenantStorage.run({ tenantId: 'a' }, () => methods.getRoleByName('USER'));
    expect(raced()).toBe(true);
    expect(role).toMatchObject({ name: 'USER', tenantId: 'a', description: 'other replica' });
    expect(await roles().countDocuments({ tenantId: 'a', name: 'USER' })).toBe(1);
  });

  it('survives concurrent provisioning of the same new tenant', async () => {
    const Role = mongoose.models.Role;
    const save = Role.prototype.save;
    const replicas = 6;
    const waiting: Array<() => void> = [];
    let released = false;
    let collisions = 0;
    jest.spyOn(Role.prototype, 'save').mockImplementation(async function (
      this: InstanceType<typeof Role>,
      ...args: unknown[]
    ) {
      // Hold every replica's first create until all of them have read "absent", then release.
      if (!released && this.isNew && this.get('name') === 'ADMIN') {
        await new Promise<void>((release) => {
          waiting.push(release);
          if (waiting.length === replicas) {
            released = true;
            waiting.forEach((go) => go());
          }
        });
      }
      try {
        return await save.apply(this, args);
      } catch (error) {
        // Only ADMIN is held at the barrier; USER may collide too, depending on scheduling.
        if ((error as { code?: number }).code === 11000 && this.get('name') === 'ADMIN') {
          collisions++;
        }
        throw error;
      }
    });

    await expect(
      Promise.all(Array.from({ length: replicas }, () => methods.ensureRolesForTenant('c'))),
    ).resolves.toHaveLength(replicas);
    expect(collisions).toBe(replicas - 1);
    expect(await roles().countDocuments({ tenantId: 'c' })).toBe(2);
  });

  it('still fails on a duplicate key that is not the tenant role', async () => {
    const Role = mongoose.models.Role;
    const duplicate = Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    const save = jest.spyOn(Role.prototype, 'save').mockRejectedValue(duplicate);
    await expect(methods.ensureRolesForTenant('d')).rejects.toThrow('E11000');
    // The first duplicate rereads and retries once; the second one is not another replica's role.
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('caches and returns the role another replica created, like a normal read', async () => {
    const store = new Map<string, unknown>();
    const cache = {
      get: jest.fn(async (key: string) => store.get(key)),
      set: jest.fn(async (key: string, value: unknown) => void store.set(key, value)),
    };
    const cached = createRoleMethods(mongoose, { getCache: () => cache });
    loseNextCreate('a');

    const role = await tenantStorage.run({ tenantId: 'a' }, () => cached.getRoleByName('USER'));

    expect(role).toMatchObject({ name: 'USER', tenantId: 'a', description: 'other replica' });
    expect(role).not.toBeInstanceOf(mongoose.Document);
    expect(cache.set).toHaveBeenCalledWith(expect.any(String), role);
  });

  describe.each([
    ['while base roles exist', false],
    ['after G1, from the loaded policy', true],
  ])('a new tenant %s', (_label, afterG1) => {
    it('does not inherit another tenant divergence', async () => {
      await methods.ensureRolesForTenant('a');
      if (afterG1) {
        methods.setInitialRolePolicy(basePolicy());
        await roles().deleteMany({ tenantId: null });
      }
      await tenantStorage.run({ tenantId: 'a' }, () =>
        methods.updateAccessPermissions('USER', { MARKETPLACE: { USE: true } }),
      );

      await methods.ensureRolesForTenant('b');

      expect((await read('a'))?.permissions.MARKETPLACE.USE).toBe(true);
      const b = await read('b');
      expect(b?.permissions.MARKETPLACE.USE).toBe(false);
      expect(b?.inheritedPermissions.MARKETPLACE.USE).toBe(false);
      expect(b?.permissionOverrides ?? []).toEqual([]);
    });
  });

  it('warns when a new tenant role inherits a base grant above the code default', async () => {
    await runAsSystem(() =>
      methods.updateAccessPermissions('USER', { MARKETPLACE: { USE: true } }),
    );
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);

    await methods.ensureRolesForTenant('b');

    expect((await read('b'))?.permissions.MARKETPLACE.USE).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      '[roles] Tenant role inherited grants above the code default',
      { tenantId: 'b', role: 'USER', keys: ['MARKETPLACE.USE'] },
    );
    expect(warn).not.toHaveBeenCalledWith(
      '[roles] Tenant role inherited grants above the code default',
      expect.objectContaining({ role: 'ADMIN' }),
    );
  });

  it('warns when a backfilled tenant leaf inherits a base grant above the code default', async () => {
    await runAsSystem(() =>
      methods.updateAccessPermissions('USER', { MARKETPLACE: { USE: true } }),
    );
    await methods.ensureRolesForTenant('b');
    await roles().updateOne(
      { tenantId: 'b', name: 'USER' },
      { $unset: { 'permissions.MARKETPLACE.USE': '' } },
    );
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);

    await methods.ensureRolesForTenant('b');

    expect(warn).toHaveBeenCalledWith(
      '[roles] Tenant role inherited grants above the code default',
      { tenantId: 'b', role: 'USER', keys: ['MARKETPLACE.USE'] },
    );
  });

  it('warns when a tenant inherits a grant the code default does not define', async () => {
    await runAsSystem(() =>
      methods.updateAccessPermissions('USER', { MARKETPLACE: { USE: true } }),
    );
    const marketplace = roleDefaults[SystemRoles.USER].permissions.MARKETPLACE as Record<
      string,
      boolean | undefined
    >;
    const codeDefault = marketplace.USE;
    delete marketplace.USE;
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    try {
      await methods.ensureRolesForTenant('b');
    } finally {
      marketplace.USE = codeDefault;
    }

    expect(warn).toHaveBeenCalledWith(
      '[roles] Tenant role inherited grants above the code default',
      { tenantId: 'b', role: 'USER', keys: ['MARKETPLACE.USE'] },
    );
  });

  it('does not warn when a new tenant inherits only the code defaults', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    await methods.ensureRolesForTenant('b');
    expect(warn).not.toHaveBeenCalledWith(
      '[roles] Tenant role inherited grants above the code default',
      expect.anything(),
    );
  });
});
