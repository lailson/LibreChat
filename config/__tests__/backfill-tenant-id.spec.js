const mongoose = require('mongoose');
const { Keyv } = require('keyv');
const { spawnSync } = require('node:child_process');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { main, createCacheAccess } = require('../backfill-tenant-id');

const executeEnv = {
  LIBRECHAT_CLI_TENANT_ID: 'tenant-a',
  USE_REDIS: 'true',
  REDIS_URI: 'redis://127.0.0.1:6379',
  REDIS_KEY_PREFIX: 'disposable-test',
};

let mongo;
const lines = [];
const deps = {
  connect: async () => mongoose.connect(mongo.getUri(), { autoIndex: false, autoCreate: false }),
  disconnect: () => mongoose.disconnect(),
  connection: mongoose.connection,
  invalidateUsers: async () => undefined,
  verifyCache: async () => undefined,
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

it.each([undefined, '', '__SYSTEM__', 'a/b', ' tenant-a', 'a'.repeat(129)])(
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
  const env = executeEnv;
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
  expect(await main(['--execute'], executeEnv, deps)).toBe(1);
  expect(lines.join('\n')).toContain(insertedId.toHexString());
  expect(lines.join('\n')).not.toContain('secret message');
  await deps.connect();
  expect(await mongoose.connection.collection('users').countDocuments({ tenantId: null })).toBe(1);
});

it.each([
  { USE_REDIS: undefined },
  { USE_REDIS: 'false' },
  { REDIS_URI: undefined },
  { REDIS_KEY_PREFIX: undefined },
  { REDIS_KEY_PREFIX: ' ' },
  { REDIS_KEY_PREFIX: undefined, REDIS_KEY_PREFIX_VAR: 'MISSING_NAMESPACE' },
  { REDIS_KEY_PREFIX_VAR: 'STACK_NAMESPACE', STACK_NAMESPACE: 'other' },
  { FORCED_IN_MEMORY_CACHE_NAMESPACES: 'AUTH_USER_DOC' },
])('refuses execute without explicit Redis and namespace: %j', async (overrides) => {
  const connect = jest.fn();
  await expect(
    main(['--execute'], { ...executeEnv, ...overrides }, { ...deps, connect }),
  ).rejects.toThrow('Redis');
  expect(connect).not.toHaveBeenCalled();
});

it('uses the real invalidator to evict cached auth variants during the Mongo backfill', async () => {
  const { setCachedAuthUserDoc, buildAuthUserDocReverseIndexKey } = require('@librechat/api');
  const store = new Keyv();
  await deps.connect();
  const user = await mongoose.connection.collection('users').findOne({});
  await setCachedAuthUserDoc(store, 'jwt-variant', user);
  await setCachedAuthUserDoc(store, 'oidc-variant', user);
  expect(await store.get('jwt-variant')).toBeDefined();
  await deps.disconnect();
  expect(await main(['--execute'], executeEnv, { ...deps, ...createCacheAccess(store) })).toBe(0);
  expect(await store.get('jwt-variant')).toBeUndefined();
  expect(await store.get('oidc-variant')).toBeUndefined();
  expect(await store.get(buildAuthUserDocReverseIndexKey(String(user._id)))).toBeUndefined();
});

it('reports the cache phase safely and writes nothing when the real cache probe fails', async () => {
  const store = new Keyv();
  jest.spyOn(store, 'set').mockRejectedValueOnce(new Error('private@example.test'));
  expect(await main(['--execute'], executeEnv, { ...deps, ...createCacheAccess(store) })).toBe(1);
  expect(lines.join('\n')).toContain('collection=users phase=cache');
  expect(lines.join('\n')).not.toContain('private@example.test');
  await deps.connect();
  expect(await mongoose.connection.collection('users').countDocuments({ tenantId: null })).toBe(1);
});

it('reports the collection and write phase without driver values', async () => {
  jest
    .spyOn(mongoose.mongo.Collection.prototype, 'updateMany')
    .mockRejectedValueOnce(new Error('private@example.test'));
  try {
    expect(await main(['--execute'], executeEnv, deps)).toBe(1);
    expect(lines.join('\n')).toContain('collection=users phase=write');
    expect(lines.join('\n')).not.toContain('private@example.test');
  } finally {
    jest.restoreAllMocks();
  }
});

it('fails closed when the real best-effort invalidator cannot delete the reverse index', async () => {
  const { setCachedAuthUserDoc } = require('@librechat/api');
  const store = new Keyv();
  await setCachedAuthUserDoc(store, 'jwt-key', { id: 'test-user' });
  jest.spyOn(store, 'delete').mockResolvedValueOnce(false);
  await expect(createCacheAccess(store).invalidateUsers(['test-user'])).rejects.toThrow(
    'Auth cache invalidation failed',
  );
});

it('accepts an explicitly resolved namespace variable', async () => {
  expect(
    await main(
      ['--execute'],
      {
        ...executeEnv,
        REDIS_KEY_PREFIX: undefined,
        REDIS_KEY_PREFIX_VAR: 'STACK_NAMESPACE',
        STACK_NAMESPACE: 'disposable-test',
      },
      deps,
    ),
  ).toBe(0);
});

it('keeps dry-run independent from cache credentials and probes', async () => {
  const verifyCache = jest.fn();
  expect(
    await main(['--dry-run'], { LIBRECHAT_CLI_TENANT_ID: 'tenant-a' }, { ...deps, verifyCache }),
  ).toBe(0);
  expect(verifyCache).not.toHaveBeenCalled();
});

it('prints complete duplicate counts with bounded identifiers and no indexed values', async () => {
  await deps.connect();
  const roles = mongoose.connection.collection('roles');
  await roles.createIndex({ name: 1, tenantId: 1 }, { unique: true });
  await roles.insertMany([
    { name: 'private@example.test' },
    { name: 'private@example.test', tenantId: 'tenant-a' },
  ]);
  await deps.disconnect();
  expect(await main(['--execute', '--id-limit=1'], executeEnv, deps)).toBe(1);
  expect(lines).toContain('roles: 1 / 0 / 1 / 0 / 2');
  expect(lines.filter((line) => line.startsWith('roles: duplicate_id='))).toHaveLength(1);
  expect(lines.join('\n')).not.toContain('private@example.test');
  await deps.connect();
  expect(await mongoose.connection.collection('users').countDocuments({ tenantId: null })).toBe(1);
});
