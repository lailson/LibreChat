import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { roleDefaults, SystemRoles } from 'librechat-data-provider';
import { _resetStrictCache } from '~/models/plugins/tenantIsolation';
import { PrincipalType } from 'librechat-data-provider';
import { tenantStorage } from '~/config/tenantContext';
import { createRoleMethods, RoleConflictError } from './role';
import { createMethods } from '~/methods';
import { createModels } from '~/models';

/**
 * #516: with TENANT_ISOLATION_STRICT off, a call without tenant context (boot, jobs,
 * a platform admin without tenant) addresses the base partition only. A name-only
 * filter would otherwise read or write whichever tenant's role MongoDB returns first.
 */
describe('role methods without tenant context', () => {
  let server: MongoMemoryServer;
  const methods = createRoleMethods(mongoose);
  const roles = () => mongoose.connection.db!.collection('roles');
  const users = () => mongoose.connection.db!.collection('users');
  const read = (tenantId: string | null, name: string) => roles().findOne({ tenantId, name });

  beforeAll(async () => {
    delete process.env.TENANT_ISOLATION_STRICT;
    _resetStrictCache();
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    await mongoose.models.Role.init();
  }, 60_000);
  beforeEach(async () => {
    await roles().deleteMany({});
    await users().deleteMany({});
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  it('writes a permission edit to the base role, not a tenant role stored first', async () => {
    await roles().insertMany([
      { ...roleDefaults.USER, tenantId: 'a', description: 'tenant a' },
      { ...roleDefaults.USER, description: 'base' },
    ]);

    await methods.updateAccessPermissions(SystemRoles.USER, { MARKETPLACE: { USE: true } });

    expect((await read(null, 'USER'))?.permissions.MARKETPLACE.USE).toBe(true);
    expect((await read('a', 'USER'))?.permissions.MARKETPLACE.USE).toBe(false);
  });

  it('migrates a legacy top-level permission on the base role only', async () => {
    const legacy = { name: 'USER', permissions: {}, MARKETPLACE: { USE: true } };
    await roles().insertMany([
      { ...legacy, tenantId: 'a' },
      { ...legacy, description: 'base' },
    ]);

    await methods.updateAccessPermissions(SystemRoles.USER, { PROMPTS: { USE: true } });

    expect((await read(null, 'USER'))?.permissions.MARKETPLACE).toEqual({ USE: true });
    expect((await read('a', 'USER'))?.permissions).toEqual({});
  });

  it('does not rename or edit a custom role that exists only in a tenant', async () => {
    await roles().insertOne({ name: 'Coord', tenantId: 'a', description: 'tenant a' });

    expect(await methods.updateRoleByName('Coord', { description: 'changed' })).toBeNull();
    expect((await read('a', 'Coord'))?.description).toBe('tenant a');
  });

  it('does not delete a tenant custom role or reassign that tenant users', async () => {
    await roles().insertOne({ name: 'Coord', tenantId: 'a' });
    await users().insertMany([
      { email: 'a@example.invalid', role: 'Coord', tenantId: 'a' },
      { email: 'base@example.invalid', role: 'Coord' },
    ]);

    expect(await methods.deleteRoleByName('Coord')).toBeNull();

    expect(await read('a', 'Coord')).not.toBeNull();
    expect((await users().findOne({ tenantId: 'a' }))?.role).toBe('Coord');
    expect((await users().findOne({ email: 'base@example.invalid' }))?.role).toBe('USER');
  });

  it('creates a base custom role whose name a tenant already uses', async () => {
    await roles().insertOne({ name: 'Coord', tenantId: 'a' });

    await expect(methods.createRoleByName({ name: 'Coord' })).resolves.toMatchObject({
      name: 'Coord',
    });
    expect(await read(null, 'Coord')).not.toBeNull();
  });

  it('renames without tenant context only the base members of the role', async () => {
    await users().insertMany([
      { email: 'a@example.invalid', role: 'Coord', tenantId: 'a' },
      { email: 'base@example.invalid', role: 'Coord' },
    ]);

    expect(await methods.findUserIdsByRole('Coord')).toHaveLength(1);
    await methods.updateUsersByRole('Coord', 'Lead');

    expect((await users().findOne({ tenantId: 'a' }))?.role).toBe('Coord');
    expect((await users().findOne({ email: 'base@example.invalid' }))?.role).toBe('Lead');
  });

  it('counts a role only in the requested partition, or the tenant in context', async () => {
    await users().insertMany([
      { email: 'a1@example.invalid', role: 'ADMIN', tenantId: 'a' },
      { email: 'a2@example.invalid', role: 'ADMIN', tenantId: 'a' },
      { email: 'base@example.invalid', role: 'ADMIN' },
    ]);

    expect(await methods.countUsersByRole('ADMIN', { tenantId: null })).toBe(1);
    expect(await methods.countUsersByRole('ADMIN', { tenantId: 'a' })).toBe(2);
    expect(
      await tenantStorage.run({ tenantId: 'a' }, () => methods.countUsersByRole('ADMIN')),
    ).toBe(2);
  });

  it('deleting a tenant custom role leaves base and other-tenant members alone', async () => {
    await roles().insertMany([
      { name: 'Coord', tenantId: 'a' },
      { name: 'Coord', tenantId: 'b' },
      { name: 'Coord' },
    ]);
    await users().insertMany([
      { email: 'a@example.invalid', role: 'Coord', tenantId: 'a' },
      { email: 'b@example.invalid', role: 'Coord', tenantId: 'b' },
      { email: 'base@example.invalid', role: 'Coord' },
    ]);

    await tenantStorage.run({ tenantId: 'a' }, () => methods.deleteRoleByName('Coord'));

    expect(await read('a', 'Coord')).toBeNull();
    expect(await read('b', 'Coord')).not.toBeNull();
    expect(await read(null, 'Coord')).not.toBeNull();
    expect((await users().findOne({ tenantId: 'a' }))?.role).toBe('USER');
    expect((await users().findOne({ tenantId: 'b' }))?.role).toBe('Coord');
    expect((await users().findOne({ email: 'base@example.invalid' }))?.role).toBe('Coord');
  });

  it('reports a concurrent duplicate create as a role conflict', async () => {
    const Role = mongoose.models.Role;
    const save = Role.prototype.save;
    jest.spyOn(Role.prototype, 'save').mockImplementationOnce(async function (
      this: InstanceType<typeof Role>,
      ...args: unknown[]
    ) {
      // Another request inserts the same role after this one's existence check.
      await roles().insertOne({ name: 'Coord' });
      return save.apply(this, args);
    });

    await expect(methods.createRoleByName({ name: 'Coord' })).rejects.toBeInstanceOf(
      RoleConflictError,
    );
    expect(await roles().countDocuments({ name: 'Coord' })).toBe(1);
  });

  describe('delete cascade fenced by partition', () => {
    const all = createMethods(mongoose);
    const acl = () => mongoose.connection.db!.collection('aclentries');
    const configs = () => mongoose.connection.db!.collection('configs');
    const grants = () => mongoose.connection.db!.collection('systemgrants');
    const role = { principalType: PrincipalType.ROLE, principalId: 'Coord' };

    beforeEach(async () => {
      await Promise.all([acl().deleteMany({}), configs().deleteMany({}), grants().deleteMany({})]);
      await acl().insertMany([{ ...role, tenantId: 'a' }, { ...role }]);
      await configs().insertMany([{ ...role, tenantId: 'a' }, { ...role }]);
      await grants().insertMany([
        { ...role, capability: 'read:configs', tenantId: 'a' },
        { ...role, capability: 'read:configs' },
      ]);
    });

    it('removes only base records for a base role', async () => {
      await all.deleteAclEntries({ ...role, tenantId: null });
      await all.deleteConfig(PrincipalType.ROLE, 'Coord', undefined, { tenantId: null });
      await all.deleteGrantsForPrincipal(PrincipalType.ROLE, 'Coord', { tenantId: null });

      for (const collection of [acl(), configs(), grants()]) {
        expect(await collection.countDocuments({ tenantId: 'a' })).toBe(1);
        expect(await collection.countDocuments({ tenantId: { $exists: false } })).toBe(0);
      }
    });

    it('removes only that tenant records for a tenant role', async () => {
      await all.deleteAclEntries({ ...role, tenantId: 'a' });
      await all.deleteConfig(PrincipalType.ROLE, 'Coord', undefined, { tenantId: 'a' });
      await all.deleteGrantsForPrincipal(PrincipalType.ROLE, 'Coord', { tenantId: 'a' });

      for (const collection of [acl(), configs(), grants()]) {
        expect(await collection.countDocuments({ tenantId: 'a' })).toBe(0);
        expect(await collection.countDocuments({ tenantId: { $exists: false } })).toBe(1);
      }
    });
  });

  it('keeps tenant-scoped calls on that tenant', async () => {
    await roles().insertMany([
      { ...roleDefaults.USER, description: 'base' },
      { ...roleDefaults.USER, tenantId: 'a', description: 'tenant a' },
    ]);
    await tenantStorage.run({ tenantId: 'a' }, () =>
      methods.updateAccessPermissions(SystemRoles.USER, { MARKETPLACE: { USE: true } }),
    );
    expect((await read('a', 'USER'))?.permissions.MARKETPLACE.USE).toBe(true);
    expect((await read(null, 'USER'))?.permissions.MARKETPLACE.USE).toBe(false);
  });
});
