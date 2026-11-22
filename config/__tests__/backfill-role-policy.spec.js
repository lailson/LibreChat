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
    expect(run()).toContain('"ambiguous":true');
    expect(await roles.find({}).toArray()).toEqual(before);
    run(['--execute']);
    expect((await roles.findOne({ tenantId: 'a' })).permissions.RUN_CODE.USE).toBe(true);
    run(['--execute', '--apply-inherited']);
    expect((await roles.findOne({ tenantId: 'a' })).permissions.RUN_CODE.USE).toBe(false);
    expect(await roles.findOne({ tenantId: 'b' })).toEqual(before[1]);
    expect(run()).toContain('"differences":0');
  } finally {
    await mongoose.disconnect();
    await server.stop();
    await fs.rm(directory, { recursive: true, force: true });
  }
}, 90000);
