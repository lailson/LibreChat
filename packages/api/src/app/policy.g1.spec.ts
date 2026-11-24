import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { SystemRoles, getConfigDefaults } from 'librechat-data-provider';
import {
  createModels,
  runAsSystem,
  createMethods,
  tenantStorage,
  backfillTenantId,
  loadDefaultInterface,
} from '@librechat/data-schemas';
import type { TCustomConfig } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import { configureInterfacePermissions } from './policy';

/** Committee round 2 (#331): base role choices must survive the G1 tenant stamp. */
describe('interface role policy across the G1 tenant stamp', () => {
  let server: MongoMemoryServer;
  const methods = createMethods(mongoose);
  const roles = () => mongoose.connection.db!.collection('roles');

  /** The same steps as api/models seedDatabase. */
  const seedDatabase = () =>
    runAsSystem(async () => {
      await methods.initializeRoles();
      await methods.seedDefaultRoles();
      await methods.ensureDefaultCategories();
      await methods.seedSystemGrants();
    });

  const boot = async (config: Partial<TCustomConfig>) => {
    await seedDatabase();
    const interfaceConfig = await loadDefaultInterface({
      config,
      configDefaults: getConfigDefaults(),
    });
    return runAsSystem(() =>
      configureInterfacePermissions({
        appConfig: { config, interfaceConfig } as AppConfig,
        getInterfaceRolePolicy: methods.getInterfaceRolePolicy,
        applyInterfaceRolePolicy: methods.applyInterfaceRolePolicy,
      }),
    );
  };

  const stamp = () => backfillTenantId(mongoose.connection, { tenantId: 't1', dryRun: false });

  const readTenant = (name: SystemRoles, tenantId = 't1') =>
    roles().findOne({ tenantId, name }) as Promise<{
      permissions: Record<string, Record<string, boolean>>;
    } | null>;

  const editBase = (name: SystemRoles, permissions: Record<string, Record<string, boolean>>) =>
    runAsSystem(() => methods.updateAccessPermissions(name, permissions));

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
  }, 60_000);

  beforeEach(async () => {
    await mongoose.connection.dropDatabase();
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await server?.stop();
  });

  it('boot -> G1 -> boot keeps a base restriction the YAML does not configure', async () => {
    const config = { interface: { webSearch: false } };
    await seedDatabase();
    await editBase(SystemRoles.USER, { RUN_CODE: { USE: false } });
    await boot(config);
    await stamp();
    await boot(config);

    const user = await readTenant(SystemRoles.USER);
    expect(user?.permissions.RUN_CODE.USE).toBe(false);
    expect(await roles().countDocuments({ tenantId: null })).toBe(0);
  });

  it('keeps an absent-from-YAML key edited through the API, with no interface config at all', async () => {
    await seedDatabase();
    await editBase(SystemRoles.ADMIN, { BOOKMARKS: { USE: false } });
    await boot({});
    await stamp();
    await boot({});
    await boot({});

    expect((await readTenant(SystemRoles.ADMIN))?.permissions.BOOKMARKS.USE).toBe(false);
    expect((await readTenant(SystemRoles.USER))?.permissions.BOOKMARKS.USE).toBe(true);
  });

  it('keeps an API value that diverges from a YAML-configured key, and YAML keys still follow YAML', async () => {
    await boot({ interface: { runCode: true, webSearch: false } });
    await editBase(SystemRoles.USER, { RUN_CODE: { USE: false } });
    await stamp();
    await boot({ interface: { runCode: true, webSearch: false } });
    await boot({ interface: { runCode: true, webSearch: true } });

    const user = await readTenant(SystemRoles.USER);
    expect(user?.permissions.RUN_CODE.USE).toBe(false);
    expect(user?.permissions.WEB_SEARCH.USE).toBe(true);
  });

  it('seedDatabase -> backfillTenantId -> seedDatabase recreates no global role', async () => {
    await boot({ interface: { runCode: false } });
    await stamp();
    await seedDatabase();
    await boot({ interface: { runCode: false } });

    expect(await roles().countDocuments({ tenantId: null })).toBe(0);
    expect(await roles().countDocuments({ tenantId: 't1', name: { $in: ['USER', 'ADMIN'] } })).toBe(
      2,
    );
    expect((await readTenant(SystemRoles.USER))?.permissions.RUN_CODE.USE).toBe(false);
  });

  it('a tenant role created lazily by another methods instance after G1 applies the YAML', async () => {
    await boot({ interface: { runCode: false } });
    await stamp();
    await boot({ interface: { runCode: false } });

    const other = createMethods(mongoose);
    const role = await tenantStorage.run({ tenantId: 't2' }, () =>
      other.getRoleByName(SystemRoles.USER),
    );
    expect(role.permissions.RUN_CODE?.USE).toBe(false);
    expect((await readTenant(SystemRoles.USER, 't2'))?.permissions.RUN_CODE.USE).toBe(false);
  });
});
