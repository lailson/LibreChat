import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { roleDefaults, SystemRoles } from 'librechat-data-provider';
import { getTenantId, runAsSystem, tenantStorage } from '~/config/tenantContext';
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
    await expect(
      Promise.all(Array.from({ length: 6 }, () => methods.ensureRolesForTenant('c'))),
    ).resolves.toHaveLength(6);
    expect(await roles().countDocuments({ tenantId: 'c' })).toBe(2);
  });

  it('still fails on a duplicate key that is not the tenant role', async () => {
    const Role = mongoose.models.Role;
    const duplicate = Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    jest.spyOn(Role.prototype, 'save').mockRejectedValue(duplicate);
    jest.spyOn(Role, 'findOne');
    await expect(methods.ensureRolesForTenant('d')).rejects.toThrow('E11000');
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

  it('does not warn when a new tenant inherits only the code defaults', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    await methods.ensureRolesForTenant('b');
    expect(warn).not.toHaveBeenCalledWith(
      '[roles] Tenant role inherited grants above the code default',
      expect.anything(),
    );
  });
});
