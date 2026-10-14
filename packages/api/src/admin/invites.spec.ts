import mongoose from 'mongoose';
import { logger } from '@librechat/data-schemas';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels } from '@librechat/data-schemas';
import { finishInvite } from './invites';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

let mongoServer: MongoMemoryServer;
let methods: ReturnType<typeof createMethods>;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  createModels(mongoose);
  methods = createMethods(mongoose);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  await mongoose.models.Token.deleteMany({});
});

/** Stores an invite the way the admin route does and returns the record finishInvite gets. */
const stored = async (token: string, createdAt: number, tenantId = 'senai') => {
  const doc = await methods.createToken({
    userId: new mongoose.Types.ObjectId(),
    email: 'pedro@example.com',
    token,
    type: 'invite',
    tenantId,
    expiresIn: 604800,
  });
  // createToken stamps createdAt itself; pin it so "older" is deterministic
  await mongoose.models.Token.updateOne({ token }, { $set: { createdAt: new Date(createdAt) } });
  return { createdAt: new Date(createdAt), expiresAt: doc.expiresAt };
};
const left = async () => (await mongoose.models.Token.find({}).lean()).map((t) => t.token).sort();

const base = { email: 'pedro@example.com', tenantId: 'senai' };
const sent = { sendInviteEmail: jest.fn().mockResolvedValue(undefined) };

describe('finishInvite', () => {
  it('once the email went out, the older pending invites of the address go', async () => {
    await stored('old', Date.parse('2026-10-13T10:00:00Z'));
    const invite = await stored('new', Date.parse('2026-10-13T11:00:00Z'));

    const result = await finishInvite(
      { ...base, invite },
      { ...sent, deleteOtherInvites: methods.deleteOtherInvites },
    );

    expect(result).toEqual({ expiresAt: invite.expiresAt, emailSent: true, replaced: 1 });
    expect(await left()).toEqual(['new']);
  });

  it('a failed send replaces nothing: the old link may be the only one that arrived', async () => {
    await stored('old', Date.parse('2026-10-13T10:00:00Z'));
    const invite = await stored('new', Date.parse('2026-10-13T11:00:00Z'));

    const result = await finishInvite(
      { ...base, invite },
      {
        sendInviteEmail: jest.fn().mockRejectedValue(new Error('smtp down')),
        deleteOtherInvites: methods.deleteOtherInvites,
      },
    );

    expect(result).toEqual({ expiresAt: invite.expiresAt, emailSent: false, replaced: 0 });
    expect(await left()).toEqual(['new', 'old']);
    // the send failure is logged (sanitized), not swallowed
    expect(logger.warn).toHaveBeenCalledWith(
      '[admin/invites] Invite email not sent',
      expect.any(Object),
    );
  });

  it('a failed replacement is reported with a stable code and no database text', async () => {
    const invite = await stored('new', Date.parse('2026-10-13T11:00:00Z'));

    const result = await finishInvite(
      { ...base, invite },
      {
        ...sent,
        deleteOtherInvites: jest.fn().mockRejectedValue(new Error('mongo reset at 10.0.0.3')),
      },
    );

    expect(result).toEqual({
      expiresAt: invite.expiresAt,
      emailSent: true,
      replaced: 0,
      replaceError: 'REPLACE_FAILED',
    });
    expect(JSON.stringify(result)).not.toContain('10.0.0.3');
  });
});
