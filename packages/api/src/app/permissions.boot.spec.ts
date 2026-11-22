import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  SystemRoles,
  Permissions,
  PermissionTypes,
  getConfigDefaults,
} from 'librechat-data-provider';
import {
  createModels,
  createMethods,
  runAsSystem,
  tenantStorage,
  loadDefaultInterface,
} from '@librechat/data-schemas';
import type { TCustomConfig } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import { updateInterfacePermissions } from './permissions';

describe('MCP role permissions across boots (#458)', () => {
  let server: MongoMemoryServer;
  const methods = createMethods(mongoose);

  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
  }, 60_000);

  beforeEach(async () => {
    await runAsSystem(async () => {
      await mongoose.models.Role.deleteMany({});
    });
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await server?.stop();
  });

  it('applies the configured base policy when provisioning or lazily creating tenant roles', async () => {
    const config = { interface: { runCode: false, webSearch: false } };
    const interfaceConfig = await loadDefaultInterface({
      config,
      configDefaults: getConfigDefaults(),
    });
    await runAsSystem(async () => {
      await methods.initializeRoles();
      await updateInterfacePermissions({
        appConfig: { config, interfaceConfig } as AppConfig,
        getRoleByName: methods.getRoleByName,
        updateAccessPermissions: async (roleName, updates, role) => {
          const permissions: Record<string, Record<string, boolean>> = {};
          for (const [type, block] of Object.entries(updates)) {
            permissions[type] = {};
            for (const [permission, value] of Object.entries(block)) {
              if (value !== undefined) permissions[type][permission] = value;
            }
          }
          await methods.updateAccessPermissions(roleName, permissions, role ?? undefined);
        },
      });
    });
    await methods.ensureRolesForTenant('tenant-a');
    for (const tenantId of ['tenant-a', 'tenant-b']) {
      await tenantStorage.run({ tenantId }, async () => {
        for (const name of [SystemRoles.USER, SystemRoles.ADMIN]) {
          const role = await methods.getRoleByName(name);
          expect(role.permissions.RUN_CODE?.USE).toBe(false);
          expect(role.permissions.WEB_SEARCH?.USE).toBe(false);
        }
      });
    }
  });

  it('preserves existing tenant choices when the base policy changes', async () => {
    await methods.ensureRolesForTenant('tenant-a');
    await runAsSystem(async () => {
      await methods.initializeRoles();
      await methods.updateAccessPermissions(SystemRoles.USER, { RUN_CODE: { USE: false } });
    });
    await methods.ensureRolesForTenant('tenant-a');
    await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
      expect((await methods.getRoleByName(SystemRoles.USER)).permissions.RUN_CODE?.USE).toBe(true);
    });
  });

  it.each<Partial<TCustomConfig>>([
    {},
    { interface: {} },
    { interface: { mcpServers: { use: true } } },
  ])('preserves operator choices and tenant isolation with config %j', async (config) => {
    const interfaceConfig = await loadDefaultInterface({
      config,
      configDefaults: getConfigDefaults(),
    });
    const appConfig = { config, interfaceConfig } as AppConfig;
    await methods.ensureRolesForTenant('tenant-a');
    await methods.ensureRolesForTenant('tenant-b');

    const readCreate = async (tenantId: string, roleName = SystemRoles.USER) =>
      tenantStorage.run({ tenantId }, async () => {
        const role = await methods.getRoleByName(roleName);
        return role.permissions[PermissionTypes.MCP_SERVERS]?.[Permissions.CREATE];
      });
    const boot = async () => {
      await methods.ensureRolesForTenant('tenant-a');
      await updateInterfacePermissions({
        appConfig,
        getRoleByName: methods.getRoleByName,
        updateAccessPermissions: async (roleName, permissionsUpdate, roleData) => {
          const updates: Record<string, Record<string, boolean>> = {};
          for (const [permissionType, permissions] of Object.entries(permissionsUpdate)) {
            const values: Record<string, boolean> = {};
            for (const [permission, value] of Object.entries(permissions)) {
              if (value !== undefined) {
                values[permission] = value;
              }
            }
            updates[permissionType] = values;
          }
          await methods.updateAccessPermissions(roleName, updates, roleData ?? undefined);
        },
        tenantId: 'tenant-a',
      });
    };

    await boot();
    // Boot is not operator intent: it must not pin YAML values as tenant overrides.
    const stored = await runAsSystem(() =>
      mongoose.models.Role.findOne({ tenantId: 'tenant-a', name: SystemRoles.USER }).lean(),
    );
    expect((stored as { permissionOverrides?: string[] })?.permissionOverrides ?? []).toEqual([]);
    expect(await readCreate('tenant-a')).toBe(false);
    expect(await readCreate('tenant-a', SystemRoles.ADMIN)).toBe(true);

    for (const create of [true, false, true]) {
      await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
        await methods.updateAccessPermissions(SystemRoles.USER, {
          [PermissionTypes.MCP_SERVERS]: { [Permissions.CREATE]: create },
        });
      });
      for (let restart = 0; restart < 2; restart++) {
        await boot();
        expect(await readCreate('tenant-a')).toBe(create);
        expect(await readCreate('tenant-a', SystemRoles.ADMIN)).toBe(true);
        expect(await readCreate('tenant-b')).toBe(false);
      }
    }
  });
});
