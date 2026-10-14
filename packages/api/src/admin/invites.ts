import { hashToken, logger } from '@librechat/data-schemas';
import type { OtherInvitesQuery } from '@librechat/data-schemas';
import { getSafeErrorMetadata } from '~/utils/errors';

export interface FinishInviteDeps {
  /** Sends the invite email; a rejection means it did not go out. */
  sendInviteEmail: () => Promise<unknown>;
  deleteOtherInvites: (query: OtherInvitesQuery) => Promise<number>;
  findToken: (query: { token: string }) => Promise<{ expiresAt?: Date } | null>;
}

export interface FinishInviteInput {
  email: string;
  tenantId?: string | null;
  /** The URL-encoded token `createInvite` returned, as sent in the invite link. */
  encodedToken: string;
}

export interface FinishInviteResult {
  expiresAt?: Date;
  emailSent: boolean;
  replaced: number;
  replaceError?: 'REPLACE_FAILED';
}

/**
 * Completes an invite that was just created: sends its email, reads its expiry by its own token
 * and, once the email went out, replaces the address's older pending invites so a resend does not
 * pile up. A failed send stays non-fatal, as it always was, and replaces nothing — the old link
 * may be the only one that ever arrived. Never throws: the invite already exists, and a 500 here
 * would make the admin resend; a failure becomes `replaceError` and a sanitized log line.
 */
export async function finishInvite(
  input: FinishInviteInput,
  deps: FinishInviteDeps,
): Promise<FinishInviteResult> {
  let emailSent = false;
  try {
    await deps.sendInviteEmail();
    emailSent = true;
  } catch {
    // non-fatal: the invite stands without its email
  }
  const result: FinishInviteResult = { emailSent, replaced: 0 };
  try {
    const keepToken = await hashToken(decodeURIComponent(input.encodedToken));
    result.expiresAt = (await deps.findToken({ token: keepToken }))?.expiresAt;
    if (emailSent) {
      result.replaced = await deps.deleteOtherInvites({
        email: input.email,
        tenantId: input.tenantId,
        keepToken,
      });
    }
  } catch (error) {
    logger.error('[admin/invites] Failed to finish invite', getSafeErrorMetadata(error));
    result.replaceError = 'REPLACE_FAILED';
  }
  return result;
}
