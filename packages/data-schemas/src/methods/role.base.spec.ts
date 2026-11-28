import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { roleDefaults, SystemRoles } from 'librechat-data-provider';
import { _resetStrictCache } from '~/models/plugins/tenantIsolation';
import { tenantStorage } from '~/config/tenantContext';
import { createRoleMethods } from './role';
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
