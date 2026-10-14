import { hashToken } from '@librechat/data-schemas';
import { finishInvite } from './invites';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const input = { email: 'pedro@example.com', tenantId: 'senai', encodedToken: 'abc%2Bdef' };
const expiresAt = new Date('2026-10-20T00:00:00Z');

const deps = (over: Partial<Parameters<typeof finishInvite>[1]> = {}) => ({
  sendInviteEmail: jest.fn().mockResolvedValue(undefined),
  deleteOtherInvites: jest.fn().mockResolvedValue(2),
  findToken: jest.fn().mockResolvedValue({ expiresAt }),
  ...over,
});

describe('finishInvite', () => {
  it('sends, reads the expiry by its own token and replaces the older invites', async () => {
    const d = deps();
    const result = await finishInvite(input, d);
    const keepToken = await hashToken('abc+def');
    expect(result).toEqual({ emailSent: true, replaced: 2, expiresAt });
    expect(d.findToken).toHaveBeenCalledWith({ token: keepToken });
    expect(d.deleteOtherInvites).toHaveBeenCalledWith({
      email: input.email,
      tenantId: input.tenantId,
      keepToken,
    });
  });

  it('replaces nothing when the email did not go out, and still answers', async () => {
    const d = deps({ sendInviteEmail: jest.fn().mockRejectedValue(new Error('smtp down')) });
    const result = await finishInvite(input, d);
    expect(result).toEqual({ emailSent: false, replaced: 0, expiresAt });
    expect(d.deleteOtherInvites).not.toHaveBeenCalled();
  });

  it('never throws: a database failure becomes a stable code with no database text', async () => {
    const d = deps({
      deleteOtherInvites: jest
        .fn()
        .mockRejectedValue(new Error('mongo: connection reset at 10.0.0.3')),
    });
    const result = await finishInvite(input, d);
    expect(result).toEqual({
      emailSent: true,
      replaced: 0,
      expiresAt,
      replaceError: 'REPLACE_FAILED',
    });
    expect(JSON.stringify(result)).not.toContain('10.0.0.3');
  });

  it('a bad token encoding is a reported failure, not a 500 after the email went out', async () => {
    const d = deps();
    const result = await finishInvite({ ...input, encodedToken: '%E0%A4%A' }, d);
    expect(result).toMatchObject({ emailSent: true, replaced: 0, replaceError: 'REPLACE_FAILED' });
  });
});
