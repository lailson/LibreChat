const mongoose = require('mongoose');
const { logger } = require('@librechat/data-schemas');
const { MongoMemoryServer } = require('mongodb-memory-server');

const dbModels = require('~/db/models');

logger.silent = true;

let mongoServer;
let Token;
let createInvite, getInvite;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());

  Token = dbModels.Token;
  ({ createInvite, getInvite } = require('~/models/inviteUser'));
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  await Token.deleteMany({});
});

describe('createInvite', () => {
  it('stores the email lowercased, which is the only form findToken ever queries', async () => {
    await createInvite('Pedro@Example.com');

    const stored = await Token.findOne({ type: 'invite' }).lean();
    expect(stored.email).toBe('pedro@example.com');
  });

  it('trims surrounding whitespace', async () => {
    await createInvite('  Pedro@Example.com  ');

    const stored = await Token.findOne({ type: 'invite' }).lean();
    expect(stored.email).toBe('pedro@example.com');
  });
});

describe('createInvite result', () => {
  it('returns the link token and the stored record, so callers need no read-back', async () => {
    const created = await createInvite('pedro@example.com');
    expect(typeof created.encodedToken).toBe('string');
    expect(created.invite.createdAt).toBeInstanceOf(Date);
    expect(created.invite.expiresAt.getTime()).toBeGreaterThan(created.invite.createdAt.getTime());
  });
});

describe('getInvite', () => {
  it('redeems an invite created with uppercase letters, whatever casing the invitee types', async () => {
    const { encodedToken: token } = await createInvite('Pedro@Example.com');

    await expect(getInvite(token, 'pedro@example.com')).resolves.toMatchObject({
      email: 'pedro@example.com',
    });
    await expect(getInvite(token, 'Pedro@Example.com')).resolves.toMatchObject({
      email: 'pedro@example.com',
    });
    await expect(getInvite(token, '  PEDRO@EXAMPLE.COM ')).resolves.toMatchObject({
      email: 'pedro@example.com',
    });
  });

  it('still refuses an email that is not the invited one', async () => {
    const { encodedToken: token } = await createInvite('pedro@example.com');

    await expect(getInvite(token, 'someone.else@example.com')).resolves.toMatchObject({
      error: true,
      message: 'Invite not found or email does not match',
    });
  });

  it('still refuses a token that does not exist', async () => {
    await createInvite('pedro@example.com');

    await expect(getInvite('not-a-real-token', 'pedro@example.com')).resolves.toMatchObject({
      error: true,
    });
  });
});

describe('getInvite without an email', () => {
  it('refuses a token-only lookup instead of matching and consuming the invite', async () => {
    const { encodedToken: token } = await createInvite('pedro@example.com');

    await expect(getInvite(token, undefined)).resolves.toMatchObject({ error: true });
    await expect(getInvite(token, '')).resolves.toMatchObject({ error: true });

    expect(await Token.countDocuments({ type: 'invite' })).toBe(1);
  });
});
