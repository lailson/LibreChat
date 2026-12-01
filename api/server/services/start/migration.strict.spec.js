/**
 * Task #650: the permission-migration checks that run at boot, under TENANT_ISOLATION_STRICT.
 *
 * `checkMigrations()` runs outside any request. Its two checks read tenant-isolated models
 * (AccessRole, AclEntry, Agent, PromptGroup); without a context they failed closed in strict
 * mode, logged an error and reported zero pending migrations, hiding the warning.
 *
 * Proves: with real models on an in-memory Mongo in strict mode, the checks count the
 * unmigrated agents and prompt groups of every tenant, and write nothing to them.
 *
 * End to end, `checkMigrations()` also runs the real global project integrity step first. It goes
 * through the raw `projects` collection (no tenant plugin), so in strict mode without context it
 * neither throws nor fails closed: it dedupes the "instance" project and builds its unique index.
 * When it does fail for its own reasons (here, a conflicting index), it logs and returns, and the
 * permission checks still run.
 *
 * Does not prove: the migration itself (a separate script).
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const mockLogAgentMigrationWarning = jest.fn();
const mockLogPromptMigrationWarning = jest.fn();
const mockCheckAgentPermissionsMigration = jest.fn();

jest.mock('@librechat/api', () => {
  const actual = jest.requireActual('@librechat/api');
  return {
    ...actual,
    checkAgentPermissionsMigration: (...args) => {
      mockCheckAgentPermissionsMigration(...args);
      return actual.checkAgentPermissionsMigration(...args);
    },
    logAgentMigrationWarning: (...args) => mockLogAgentMigrationWarning(...args),
    logPromptMigrationWarning: (...args) => mockLogPromptMigrationWarning(...args),
  };
});
jest.mock('~/models', () => {
  const mongoose = require('mongoose');
  const { createMethods } = require('@librechat/data-schemas');
  return {
    findRoleByIdentifier: (...args) => createMethods(mongoose).findRoleByIdentifier(...args),
  };
});

const TENANTS = ['tenant-a', 'tenant-b'];
const ROLE_IDS = [
  'agent_owner',
  'agent_viewer',
  'agent_editor',
  'promptGroup_owner',
  'promptGroup_viewer',
  'promptGroup_editor',
];

describe('checkMigrations at boot under TENANT_ISOLATION_STRICT', () => {
  const OLD_ENV = process.env;
  let mongoServer;
  let checkMigrations;

  beforeAll(async () => {
    process.env = { ...OLD_ENV, TENANT_ISOLATION_STRICT: 'true' };
    mongoose.set('autoIndex', false);
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    require('@librechat/data-schemas').createModels(mongoose);
    ({ checkMigrations } = require('./migration'));

    const db = mongoose.connection.db;
    await db.collection('accessroles').insertMany(
      ROLE_IDS.map((accessRoleId) => ({
        accessRoleId,
        name: accessRoleId,
        resourceType: accessRoleId.split('_')[0],
        permBits: 1,
      })),
    );
    await db.collection('agents').insertMany(
      TENANTS.map((tenantId) => ({
        id: `agent_${tenantId}`,
        name: `agent ${tenantId}`,
        provider: 'openAI',
        model: 'gpt',
        author: new mongoose.Types.ObjectId(),
        tenantId,
      })),
    );
    await db.collection('promptgroups').insertMany(
      TENANTS.map((tenantId) => ({
        name: `group ${tenantId}`,
        author: new mongoose.Types.ObjectId(),
        authorName: tenantId,
        tenantId,
      })),
    );
  }, 60000);

  beforeEach(async () => {
    jest.clearAllMocks();
    const projects = mongoose.connection.db.collection('projects');
    await projects.deleteMany({});
    await projects.dropIndexes().catch(() => undefined);
  });

  afterAll(async () => {
    process.env = OLD_ENV;
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  it('runs strict: a model read without tenant context fails closed', async () => {
    await expect(mongoose.models.Agent.countDocuments({})).rejects.toThrow(/\[TenantIsolation\]/);
  });

  it('counts the unmigrated agents and prompt groups of every tenant', async () => {
    const before = await mongoose.connection.db.collection('agents').find({}).toArray();

    await checkMigrations();

    expect(mockLogAgentMigrationWarning).toHaveBeenCalledWith(
      expect.objectContaining({ totalToMigrate: 2, privateAgents: 2 }),
    );
    expect(mockLogPromptMigrationWarning).toHaveBeenCalledWith(
      expect.objectContaining({ totalToMigrate: 2, privateGroups: 2 }),
    );
    expect(await mongoose.connection.db.collection('agents').find({}).toArray()).toEqual(before);
    expect(await mongoose.connection.db.collection('aclentries').countDocuments({})).toBe(0);
  });

  describe('end to end, with the real global project integrity step', () => {
    const INTEGRITY_ERROR = 'Failed to ensure global project integrity:';
    let errorSpy;

    beforeEach(() => {
      errorSpy = jest.spyOn(require('@librechat/data-schemas').logger, 'error');
    });

    afterEach(() => {
      errorSpy.mockRestore();
    });

    const integrityErrors = () =>
      errorSpy.mock.calls.filter(([message]) => message === INTEGRITY_ERROR);

    it('dedupes the global project without context and then runs the permission checks', async () => {
      const projects = mongoose.connection.db.collection('projects');
      const agentA = new mongoose.Types.ObjectId();
      const agentB = new mongoose.Types.ObjectId();
      await projects.insertMany([
        { name: 'instance', agentIds: [agentA], createdAt: new Date(1) },
        { name: 'instance', agentIds: [agentB], createdAt: new Date(2) },
      ]);

      await expect(checkMigrations()).resolves.toBeUndefined();

      const instances = await projects.find({ name: 'instance' }).toArray();
      expect(instances).toHaveLength(1);
      expect(instances[0].agentIds.map(String).sort()).toEqual([agentA, agentB].map(String).sort());
      const indexes = await projects.indexes();
      expect(indexes).toContainEqual(expect.objectContaining({ key: { name: 1 }, unique: true }));
      expect(integrityErrors()).toEqual([]);
      expect(mockCheckAgentPermissionsMigration).toHaveBeenCalledTimes(1);
      expect(mockLogAgentMigrationWarning).toHaveBeenCalledWith(
        expect.objectContaining({ totalToMigrate: 2, privateAgents: 2 }),
      );
    });

    it('logs a failing integrity step and still runs the permission checks', async () => {
      const projects = mongoose.connection.db.collection('projects');
      /* A non-unique index on the same key makes the unique index build fail for real. */
      await projects.createIndex({ name: 1 }, { name: 'name_1' });

      await expect(checkMigrations()).resolves.toBeUndefined();

      expect(integrityErrors()).toHaveLength(1);
      expect(mockCheckAgentPermissionsMigration).toHaveBeenCalledTimes(1);
      expect(mockLogAgentMigrationWarning).toHaveBeenCalledWith(
        expect.objectContaining({ totalToMigrate: 2, privateAgents: 2 }),
      );
      expect(mockLogPromptMigrationWarning).toHaveBeenCalledWith(
        expect.objectContaining({ totalToMigrate: 2, privateGroups: 2 }),
      );
    });
  });
});
