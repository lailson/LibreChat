const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const {
  createModels,
  createMethods,
  hashToken,
  runAsSystem,
  tenantStorage,
} = require('@librechat/data-schemas');

jest.mock('~/models', () => ({ createToken: jest.fn(), findToken: jest.fn() }));
jest.mock('~/db/models', () => {
  const mongoose = require('mongoose');
  return require('@librechat/data-schemas').createModels(mongoose);
});
const { listInvites, getInvite } = require('./inviteUser');
const mockMethods = require('~/models');

describe('invite listing across tenants', () => {
  let server;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  it('returns only the selected tenant or the legacy partition', async () => {
    const tokens = mongoose.connection.db.collection('tokens');
    const future = new Date(Date.now() + 3600000);
    await tokens.insertMany([
      { type: 'invite', tenantId: 'tenant-a', email: 'a@example.test', expiresAt: future },
      { type: 'invite', tenantId: 'tenant-b', email: 'b@example.test', expiresAt: future },
      { type: 'invite', email: 'legacy@example.test', expiresAt: future },
      { type: 'reset', tenantId: 'tenant-a', email: 'reset@example.test', expiresAt: future },
    ]);
    const a = await tenantStorage.run({ tenantId: 'tenant-a' }, async () =>
      listInvites('tenant-a'),
    );
    const b = await tenantStorage.run({ tenantId: 'tenant-b' }, async () =>
      listInvites('tenant-b'),
    );
    const legacy = await runAsSystem(async () => listInvites());
    expect(a.map((x) => x.email)).toEqual(['a@example.test']);
    expect(b.map((x) => x.email)).toEqual(['b@example.test']);
    expect(legacy.map((x) => x.email)).toEqual(['legacy@example.test']);
  });
  it('does not accept a token issued to a different tenant', async () => {
    const rawToken = 'fake-tenant-b-invite-token';
    const email = 'same@example.test';
    await mongoose.connection.db.collection('tokens').insertOne({
      userId: new mongoose.Types.ObjectId(),
      type: 'invite',
      tenantId: 'tenant-b',
      email,
      token: await hashToken(rawToken),
      expiresAt: new Date(Date.now() + 3600000),
    });
    const methods = createMethods(mongoose);
    mockMethods.findToken.mockImplementation((query) => methods.findToken(query));
    const a = await tenantStorage.run({ tenantId: 'tenant-a' }, async () =>
      getInvite(rawToken, email),
    );
    const b = await tenantStorage.run({ tenantId: 'tenant-b' }, async () =>
      getInvite(rawToken, email),
    );
    expect(a).toMatchObject({ error: true });
    expect(b).toMatchObject({ tenantId: 'tenant-b', email });
  });
});
