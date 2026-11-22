const os = require('os');
const path = require('path');
const fs = require('fs/promises');
const { spawn } = require('child_process');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

describe('tenant role provisioning command', () => {
  let server;
  let configPath;
  beforeAll(async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tenant-roles-'));
    configPath = path.join(directory, 'librechat.yaml');
    await fs.writeFile(configPath, 'version: 1.3.1\ninterface:\n  runCode: false\n');
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  const run = (env = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [path.join(__dirname, '..', 'ensure-tenant-roles.js'), 'tenant-a'],
        {
          cwd: path.join(__dirname, '..', '..'),
          env: {
            PATH: process.env.PATH,
            MONGO_URI: server.getUri(),
            NODE_ENV: 'test',
            MONGO_AUTO_INDEX: 'false',
            TENANT_ISOLATION_STRICT: 'true',
            CONFIG_PATH: configPath,
            ...env,
          },
          stdio: ['ignore', 'ignore', 'pipe'],
        },
      );
      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stderr }));
    });

  it('refuses to provision from code defaults when the configuration file is missing', async () => {
    const roles = mongoose.connection.db.collection('roles');
    await roles.deleteMany({});
    const result = await run({ CONFIG_PATH: path.join(os.tmpdir(), 'absent-librechat.yaml') });
    expect(result.code).toBe(1);
    expect(await roles.countDocuments({})).toBe(0);
  }, 30000);

  it('creates only the selected tenant roles and is idempotent', async () => {
    const roles = mongoose.connection.db.collection('roles');
    await roles.insertOne({ name: 'USER', tenantId: 'tenant-b', description: 'keep' });
    expect(await run()).toMatchObject({ code: 0 });
    expect(await run()).toMatchObject({ code: 0 });
    expect(await roles.countDocuments({ tenantId: 'tenant-a' })).toBe(2);
    expect((await roles.findOne({ tenantId: 'tenant-b' })).description).toBe('keep');
    expect(await roles.countDocuments({ tenantId: 'tenant-b' })).toBe(1);
    const role = await roles.findOne({ tenantId: 'tenant-a', name: 'USER' });
    expect(role.permissions.RUN_CODE.USE).toBe(false);
    expect(role.inheritedPermissions.RUN_CODE.USE).toBe(false);
  }, 30000);
});
