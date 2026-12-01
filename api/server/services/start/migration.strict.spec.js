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
 * Does not prove: the migration itself (a separate script), nor the global project integrity
 * step, which goes through the raw `projects` collection and is unaffected by tenant context.
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const mockLogAgentMigrationWarning = jest.fn();
const mockLogPromptMigrationWarning = jest.fn();

jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  logAgentMigrationWarning: (...args) => mockLogAgentMigrationWarning(...args),
  logPromptMigrationWarning: (...args) => mockLogPromptMigrationWarning(...args),
}));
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
});
