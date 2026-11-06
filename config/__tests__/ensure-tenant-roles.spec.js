const path = require('path');
const { spawn } = require('child_process');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

describe('tenant role provisioning command', () => {
  let server;
  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  it('creates only the selected tenant roles and is idempotent', async () => {
    const roles = mongoose.connection.db.collection('roles');
    await roles.insertOne({ name: 'USER', tenantId: 'tenant-b', description: 'keep' });
    const run = () =>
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
    expect(await run()).toMatchObject({ code: 0 });
    expect(await run()).toMatchObject({ code: 0 });
    expect(await roles.countDocuments({ tenantId: 'tenant-a' })).toBe(2);
    expect((await roles.findOne({ tenantId: 'tenant-b' })).description).toBe('keep');
    expect(await roles.countDocuments({ tenantId: 'tenant-b' })).toBe(1);
  }, 30000);
});
