import { replacePendingInvites } from './invites';

const input = { email: 'pedro@example.com', tenantId: 'senai', keepToken: 'hash-new' };

describe('replacePendingInvites', () => {
  it('replaces nothing when the new invite email did not go out', async () => {
    const deleteOtherInvites = jest.fn();
    const result = await replacePendingInvites(
      { ...input, emailSent: false },
      { deleteOtherInvites },
    );
    expect(result).toEqual({ ok: true, replaced: 0 });
    expect(deleteOtherInvites).not.toHaveBeenCalled();
  });

  it('deletes the other pending invites once the email went out', async () => {
    const deleteOtherInvites = jest.fn().mockResolvedValue(2);
    const result = await replacePendingInvites(
      { ...input, emailSent: true },
      { deleteOtherInvites },
    );
    expect(result).toEqual({ ok: true, replaced: 2 });
    expect(deleteOtherInvites).toHaveBeenCalledWith(input);
  });

  it('reports a stable code, not the database error, when the deletion fails', async () => {
    const deleteOtherInvites = jest
      .fn()
      .mockRejectedValue(new Error('mongo: connection reset at 10.0.0.3'));
    const result = await replacePendingInvites(
      { ...input, emailSent: true },
      { deleteOtherInvites },
    );
    expect(result).toEqual({ ok: false, error: { code: 'REPLACE_FAILED' } });
  });
});
