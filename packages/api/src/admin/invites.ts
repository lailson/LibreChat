export interface ReplacePendingInvitesDeps {
  deleteOtherInvites: (query: {
    email: string;
    tenantId?: string | null;
    keepToken: string;
  }) => Promise<number>;
}

export interface ReplacePendingInvitesInput {
  email: string;
  tenantId?: string | null;
  /** Stored hash of the invite just created — the one that stays. */
  keepToken: string;
  /** Whether the new invite's email went out without an error. */
  emailSent: boolean;
}

export type ReplacePendingInvitesResult =
  | { ok: true; replaced: number }
  | { ok: false; error: { code: 'REPLACE_FAILED' } };

/**
 * A new invite replaces the pending ones of the same address, so a resend does not pile up
 * invites. Only after its email went out: the route treats a send failure as non-fatal, and
 * revoking the old invites then would leave the invitee with no working link. A failure here
 * does not undo the new invite — the caller answers with it and reports the code.
 */
export async function replacePendingInvites(
  input: ReplacePendingInvitesInput,
  deps: ReplacePendingInvitesDeps,
): Promise<ReplacePendingInvitesResult> {
  if (!input.emailSent) {
    return { ok: true, replaced: 0 };
  }
  try {
    const replaced = await deps.deleteOtherInvites({
      email: input.email,
      tenantId: input.tenantId,
      keepToken: input.keepToken,
    });
    return { ok: true, replaced };
  } catch {
    return { ok: false, error: { code: 'REPLACE_FAILED' } };
  }
}
