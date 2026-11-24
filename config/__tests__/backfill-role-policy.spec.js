const path = require('node:path');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const mongoose = require('mongoose');
const { roleDefaults } = require('librechat-data-provider');
const { MongoMemoryServer } = require('mongodb-memory-server');

describe('role policy CLI boundary', () => {
  it.each([
    { LIBRECHAT_CLI_TENANT_ID: '', args: [] },
    { LIBRECHAT_CLI_TENANT_ID: '__SYSTEM__', args: ['--execute'] },
    { LIBRECHAT_CLI_TENANT_ID: 'a', args: ['--execut'] },
  ])('rejects invalid input without exposing connection data: %j', ({ args, ...env }) => {
    const result = spawnSync(
      process.execPath,
      [path.resolve(__dirname, '../backfill-role-policy.js'), ...args],
      {
        env: {
          ...process.env,
          ...env,
          MONGO_URI: 'mongodb://private-user:private-password@invalid.invalid/db',
          USE_REDIS: 'false',
          NODE_ENV: 'test',
        },
        encoding: 'utf8',
        timeout: 20000,
      },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Role policy backfill failed');
    expect(result.stdout + result.stderr).not.toMatch(
      /private-user|private-password|invalid\.invalid/,
    );
  });
});

it('backfills one tenant only after confirmation and reports no personal data', async () => {
  const server = await MongoMemoryServer.create();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'role-policy-'));
  try {
    const configPath = path.join(directory, 'librechat.yaml');
    await fs.writeFile(configPath, 'version: 1.3.1\ninterface:\n  runCode: false\n');
    await mongoose.connect(server.getUri());
    const roles = mongoose.connection.db.collection('roles');
    await roles.insertMany([
      { ...roleDefaults.USER, tenantId: 'a', description: 'private-description' },
      { ...roleDefaults.USER, tenantId: 'b', description: 'private-description' },
    ]);
    const before = await roles.find({}).toArray();
    const run = (args = []) => {
      const result = spawnSync(
        process.execPath,
        [path.resolve(__dirname, '../backfill-role-policy.js'), ...args],
        {
          env: {
            PATH: process.env.PATH,
            LIBRECHAT_CLI_TENANT_ID: 'a',
            MONGO_URI: server.getUri(),
            CONFIG_PATH: configPath,
            USE_REDIS: 'false',
            NODE_ENV: 'test',
            TENANT_ISOLATION_STRICT: 'true',
          },
          encoding: 'utf8',
          timeout: 20000,
        },
      );
      expect(result.stderr).not.toContain('Role policy backfill failed');
      expect(result.status).toBe(0);
      expect(result.stdout).not.toContain('private-description');
      return result.stdout;
    };
    const preview = run();
    expect(preview).toContain('"ambiguous":true');
    expect(preview).toMatch(/"adoptions":[1-9]/);
    expect(await roles.find({}).toArray()).toEqual(before);
    run(['--execute']);
    expect((await roles.findOne({ tenantId: 'a' })).permissions.RUN_CODE.USE).toBe(true);
    const approve = ['--execute', '--apply-inherited', '--only', 'USER.RUN_CODE.USE'];
    run(approve);
    expect((await roles.findOne({ tenantId: 'a' })).permissions.RUN_CODE.USE).toBe(false);
    expect(await roles.findOne({ tenantId: 'b' })).toEqual(before[1]);
    expect(run(approve)).toContain('"applied":0');
    expect(run()).toContain('"differences":0');
  } finally {
    await mongoose.disconnect();
    await server.stop();
    await fs.rm(directory, { recursive: true, force: true });
  }
}, 90000);

describe('role policy CLI preconditions', () => {
  let server;
  let directory;
  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'role-policy-pre-'));
    await mongoose.connect(server.getUri());
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const run = (env, args = []) =>
    spawnSync(process.execPath, [path.resolve(__dirname, '../backfill-role-policy.js'), ...args], {
      env: {
        PATH: process.env.PATH,
        LIBRECHAT_CLI_TENANT_ID: 'a',
        MONGO_URI: server.getUri(),
        USE_REDIS: 'false',
        NODE_ENV: 'test',
        ...env,
      },
      encoding: 'utf8',
      timeout: 20000,
    });

  it('fails clearly when the configuration file is missing instead of using code defaults', async () => {
    const result = run({ CONFIG_PATH: path.join(directory, 'absent.yaml') });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('librechat.yaml not found');
    expect(result.stderr).not.toContain('absent.yaml');
  });

  it('fails when the base roles do not carry the policy of this version boot', async () => {
    const configPath = path.join(directory, 'librechat.yaml');
    await fs.writeFile(configPath, 'version: 1.3.1\ninterface:\n  runCode: false\n');
    const roles = mongoose.connection.db.collection('roles');
    await roles.deleteMany({});
    await roles.insertOne({ ...roleDefaults.USER, tenantId: null });
    const result = run({ CONFIG_PATH: configPath });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('boot this application version');
  });

  it('after G1 fails when the tenant roles follow a different configuration than this YAML', async () => {
    const configPath = path.join(directory, 'librechat.yaml');
    await fs.writeFile(configPath, 'version: 1.3.1\ninterface:\n  runCode: false\n');
    const roles = mongoose.connection.db.collection('roles');
    await roles.deleteMany({});
    // Boot applied runCode: true to this tenant and recorded it as inherited.
    const permissions = { ...roleDefaults.USER.permissions, RUN_CODE: { USE: true } };
    await roles.insertOne({
      ...roleDefaults.USER,
      tenantId: 'a',
      permissions,
      inheritedPermissions: { RUN_CODE: { USE: true } },
    });
    const before = await roles.find({}).toArray();
    const result = run({ CONFIG_PATH: configPath }, ['--execute']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('boot this application version');
    expect(await roles.find({}).toArray()).toEqual(before);
  });

  it('exits non-zero, writes nothing and lists approvals that name no policy key', async () => {
    const configPath = path.join(directory, 'librechat.yaml');
    await fs.writeFile(configPath, 'version: 1.3.1\ninterface:\n  runCode: false\n');
    const roles = mongoose.connection.db.collection('roles');
    await roles.deleteMany({});
    await roles.insertOne({ ...roleDefaults.USER, tenantId: 'a' });
    const before = await roles.find({}).toArray();
    const result = run({ CONFIG_PATH: configPath }, [
      '--execute',
      '--apply-inherited',
      '--only',
      'USER.RUN_CODE.USE',
      '--only',
      'USER.RUN_CODES.USE',
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('USER.RUN_CODES.USE');
    expect(result.stderr).not.toContain('USER.RUN_CODE.USE,');
    expect(await roles.find({}).toArray()).toEqual(before);
  });

  it('warns that an in-process cache cannot reach running writers', async () => {
    const configPath = path.join(directory, 'librechat.yaml');
    await fs.writeFile(configPath, 'version: 1.3.1\n');
    await mongoose.connection.db.collection('roles').deleteMany({});
    const result = run({ CONFIG_PATH: configPath });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('application writers must be stopped');
  });
});

describe('role policy CLI shared cache', () => {
  const { usesSharedRoleCache, closeSharedRoleCache } = require('../role-policy');

  it.each([
    ['true', true],
    ['TRUE', true],
    [' true ', true],
    ['false', false],
    ['', false],
    [undefined, false],
  ])('parses USE_REDIS=%j like the application', (value, expected) => {
    expect(usesSharedRoleCache({ USE_REDIS: value })).toBe(expected);
  });

  it('closes the Redis clients so the process can end on its own', async () => {
    const ioredisClient = { quit: jest.fn().mockResolvedValue('OK') };
    const keyvRedisClient = { isOpen: true, disconnect: jest.fn().mockResolvedValue(undefined) };
    await closeSharedRoleCache({ ioredisClient, keyvRedisClient });
    expect(ioredisClient.quit).toHaveBeenCalled();
    expect(keyvRedisClient.disconnect).toHaveBeenCalled();
    await expect(
      closeSharedRoleCache({ ioredisClient: null, keyvRedisClient: { isOpen: false } }),
    ).resolves.toBeUndefined();
  });
});
