const path = require('path');
const { spawn } = require('child_process');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

describe('terms timestamp migration across tenants', () => {
  let server;
  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  it('backfills both tenants without changing users who already have a timestamp', async () => {
    const users = mongoose.connection.db.collection('users');
    const createdAt = new Date('2020-01-01T00:00:00Z');
    const acceptedAt = new Date('2021-01-01T00:00:00Z');
    await users.insertMany([
      { tenantId: 'tenant-a', termsAccepted: true, createdAt },
      { tenantId: 'tenant-b', termsAccepted: true, createdAt },
      { tenantId: 'tenant-b', termsAccepted: true, createdAt, termsAcceptedAt: acceptedAt },
      { tenantId: 'tenant-a', termsAccepted: false, createdAt },
    ]);
    const child = spawn(
      process.execPath,
      [path.join(__dirname, '..', 'migrate-terms-timestamp.js')],
      {
        cwd: path.join(__dirname, '..', '..'),
        env: {
          PATH: process.env.PATH,
          MONGO_URI: server.getUri(),
          NODE_ENV: 'test',
          MONGO_AUTO_INDEX: 'false',
          TENANT_ISOLATION_STRICT: 'true',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    let errorOutput = '';
    child.stderr.on('data', (chunk) => {
      errorOutput += chunk;
    });
    child.stdout.resume();
    child.stdin.end('y\n');
    const exitCode = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    expect({ exitCode, errorOutput }).toMatchObject({ exitCode: 0 });
    const rows = await users.find({}).toArray();
    expect(
      rows.filter(
        (row) => row.termsAccepted && row.termsAcceptedAt?.getTime() === createdAt.getTime(),
      ),
    ).toHaveLength(2);
    expect(
      rows.filter((row) => row.termsAcceptedAt?.getTime() === acceptedAt.getTime()),
    ).toHaveLength(1);
    expect(rows.find((row) => row.termsAccepted === false).termsAcceptedAt).toBeUndefined();
  }, 30000);
});
