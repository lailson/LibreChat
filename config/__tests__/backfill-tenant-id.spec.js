const mongoose = require('mongoose');
const { spawnSync } = require('node:child_process');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { main } = require('../backfill-tenant-id');

let mongo;
const lines = [];
const deps = {
  connect: async () => mongoose.connect(mongo.getUri(), { autoIndex: false, autoCreate: false }),
  disconnect: () => mongoose.disconnect(),
  connection: mongoose.connection,
  invalidateUsers: async () => undefined,
  log: (line) => lines.push(line),
};

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
});
beforeEach(async () => {
  lines.length = 0;
  await deps.connect();
  await mongoose.connection.dropDatabase();
  await mongoose.connection.collection('users').insertOne({ email: 'private@example.test' });
  await deps.disconnect();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

it('the real entrypoint suppresses sensitive operational errors', () => {
  const child = spawnSync(process.execPath, [require.resolve('../backfill-tenant-id')], {
    env: {
      ...process.env,
      LIBRECHAT_CLI_TENANT_ID: 'tenant-a',
      MONGO_URI: 'not-a-mongo-uri-private@example.test',
      USE_REDIS: 'false',
      AUTH_USER_CACHE_MODE: 'off',
    },
    encoding: 'utf8',
    timeout: 60000,
  });
  expect(child.status).toBe(1);
  expect(child.stderr).toContain('Tenant backfill failed');
  expect(child.stdout + child.stderr).not.toContain('private@example.test');
}, 90000);

it.each([undefined, '', '__SYSTEM__'])(
  'fails closed without a valid env tenant (%s)',
  async (tenantId) => {
    const connect = jest.fn();
    await expect(
      main([], { LIBRECHAT_CLI_TENANT_ID: tenantId }, { ...deps, connect }),
    ).rejects.toThrow('tenant');
    expect(connect).not.toHaveBeenCalled();
  },
);

it('defaults to dry-run and only writes with explicit execute', async () => {
  const env = { LIBRECHAT_CLI_TENANT_ID: 'tenant-a' };
  expect(await main([], env, deps)).toBe(0);
  await deps.connect();
  expect(await mongoose.connection.collection('users').countDocuments({ tenantId: null })).toBe(1);
  await deps.disconnect();
  expect(await main(['--execute', '--batch-size=1'], env, deps)).toBe(0);
  await deps.connect();
  expect(
    await mongoose.connection.collection('users').countDocuments({ tenantId: 'tenant-a' }),
  ).toBe(1);
  expect(lines.join('\n')).not.toContain('private@example.test');
});

it.each([['--execute', '--dry-run'], ['--exectue'], ['--batch-size=0']])(
  'rejects unsafe arguments %j',
  async (...args) => {
    await expect(main(args, { LIBRECHAT_CLI_TENANT_ID: 'tenant-a' }, deps)).rejects.toThrow();
  },
);

it('returns failure with safe conflict IDs and leaves legacy data untouched', async () => {
  await deps.connect();
  const { insertedId } = await mongoose.connection
    .collection('messages')
    .insertOne({ tenantId: 'tenant-b', text: 'secret message' });
  await deps.disconnect();
  expect(await main(['--execute'], { LIBRECHAT_CLI_TENANT_ID: 'tenant-a' }, deps)).toBe(1);
  expect(lines.join('\n')).toContain(insertedId.toHexString());
  expect(lines.join('\n')).not.toContain('secret message');
  await deps.connect();
  expect(await mongoose.connection.collection('users').countDocuments({ tenantId: null })).toBe(1);
});
