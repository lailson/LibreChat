import mongoose from 'mongoose';
import { SystemRoles } from 'librechat-data-provider';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { runAsSystem } from '~/config/tenantContext';
import { createRoleMethods } from './role';
import { createModels } from '~/models';

describe('boot and tenant role initialization', () => {
  let server: MongoMemoryServer;
  const methods = createRoleMethods(mongoose);
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    // A booted process always has a policy loaded; tenant roles are never created without one.
    methods.setInitialRolePolicy({});
  }, 60_000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => mongoose.connection.db!.collection('roles').deleteMany({}));

  it('boot only migrates and updates the legacy partition', async () => {
    const roles = mongoose.connection.db!.collection('roles');
    await roles.insertMany([
      {
        name: SystemRoles.USER,
        tenantId: 'tenant-a',
        permissions: { PROMPTS: { SHARED_GLOBAL: true } },
      },
      {
        name: SystemRoles.USER,
        tenantId: 'tenant-b',
        permissions: { PROMPTS: { SHARED_GLOBAL: true } },
      },
      { name: SystemRoles.USER, permissions: { PROMPTS: { SHARED_GLOBAL: true } } },
    ]);
    await runAsSystem(async () => {
      await methods.initializeRoles();
      const base = await methods.getRoleByName(SystemRoles.USER);
      expect(base.tenantId).toBeUndefined();
      await methods.updateAccessPermissions(SystemRoles.USER, { PROMPTS: { SHARE: false } }, base);
    });
    const a = await roles.findOne({ name: SystemRoles.USER, tenantId: 'tenant-a' });
    const b = await roles.findOne({ name: SystemRoles.USER, tenantId: 'tenant-b' });
    const legacy = await roles.findOne({ name: SystemRoles.USER, tenantId: null });
    expect(a?.permissions.PROMPTS).toEqual({ SHARED_GLOBAL: true });
    expect(b?.permissions.PROMPTS).toEqual({ SHARED_GLOBAL: true });
    expect(legacy?.permissions.PROMPTS.SHARE).toBe(false);
    expect(legacy?.permissions.PROMPTS.SHARED_GLOBAL).toBeUndefined();
  });

  it('ignores a projected tenant role cached under the global role key', async () => {
    const roles = mongoose.connection.db!.collection('roles');
    await roles.insertMany([
      { name: SystemRoles.USER, tenantId: 'tenant-b', description: 'foreign' },
      { name: SystemRoles.USER, description: 'base' },
    ]);
    const cache = {
      get: jest.fn().mockResolvedValue({ description: 'foreign' }),
      set: jest.fn(),
    };
    const cachedMethods = createRoleMethods(mongoose, { getCache: () => cache });
    const role = await runAsSystem(async () => cachedMethods.getRoleByName(SystemRoles.USER));
    expect(role.description).toBe('base');
    expect(role.tenantId).toBeUndefined();
  });

  it('migrates a selected tenant legacy permission without changing another tenant', async () => {
    const roles = mongoose.connection.db!.collection('roles');
    await roles.insertMany([
      {
        name: SystemRoles.USER,
        tenantId: 'tenant-a',
        permissions: { PROMPTS: { SHARED_GLOBAL: true } },
      },
      {
        name: SystemRoles.USER,
        tenantId: 'tenant-b',
        permissions: { PROMPTS: { SHARED_GLOBAL: true } },
      },
    ]);
    await methods.ensureRolesForTenant('tenant-a');
    const a = await roles.findOne({ name: SystemRoles.USER, tenantId: 'tenant-a' });
    const b = await roles.findOne({ name: SystemRoles.USER, tenantId: 'tenant-b' });
    expect(a?.permissions.PROMPTS.SHARE).toBe(true);
    expect(a?.permissions.PROMPTS.SHARED_GLOBAL).toBeUndefined();
    expect(b?.permissions.PROMPTS).toEqual({ SHARED_GLOBAL: true });
  });

  it('ensures tenant roles idempotently without changing another tenant or legacy', async () => {
    const roles = mongoose.connection.db!.collection('roles');
    await roles.insertMany([
      {
        name: SystemRoles.USER,
        tenantId: 'tenant-b',
        permissions: { PROMPTS: { SHARED_GLOBAL: true } },
      },
      { name: SystemRoles.USER, permissions: { PROMPTS: { SHARED_GLOBAL: false } } },
    ]);
    const before = await roles.find({}).sort({ _id: 1 }).toArray();
    await methods.ensureRolesForTenant('tenant-a');
    await roles.updateOne(
      { name: SystemRoles.USER, tenantId: 'tenant-a' },
      { $set: { description: 'custom' } },
    );
    await methods.ensureRolesForTenant('tenant-a');
    const tenantA = await roles.find({ tenantId: 'tenant-a' }).toArray();
    expect(tenantA.map((r) => r.name).sort()).toEqual([SystemRoles.ADMIN, SystemRoles.USER].sort());
    expect(tenantA.every((r) => r.permissions && Object.keys(r.permissions).length > 0)).toBe(true);
    expect(tenantA.find((r) => r.name === SystemRoles.USER)?.description).toBe('custom');
    expect(
      await roles
        .find({ tenantId: { $ne: 'tenant-a' } })
        .sort({ _id: 1 })
        .toArray(),
    ).toEqual(before);
    await expect(methods.ensureRolesForTenant('__SYSTEM__')).rejects.toThrow();
    await expect(methods.ensureRolesForTenant('')).rejects.toThrow();
  });
});
