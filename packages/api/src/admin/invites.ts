import { logger } from '@librechat/data-schemas';
import type { OtherInvitesQuery } from '@librechat/data-schemas';
import { getSafeErrorMetadata } from '~/utils/errors';

export interface FinishInviteDeps {
  /** Sends the invite email; a rejection means it did not go out. */
  sendInviteEmail: () => Promise<unknown>;
  deleteOtherInvites: (query: OtherInvitesQuery) => Promise<number>;
}

export interface FinishInviteInput {
  email: string;
  tenantId?: string | null;
  /** The record `createInvite` just stored. */
  invite: { createdAt: Date; expiresAt: Date };
}

export interface FinishInviteResult {
  expiresAt: Date;
  emailSent: boolean;
  replaced: number;
  replaceError?: 'REPLACE_FAILED';
}

/**
 * Completes an invite that was just created: sends its email and, once it went out, replaces the
 * address's older pending invites so a resend does not pile up. A failed send stays non-fatal, as
 * it always was, and replaces nothing — the old link may be the only one that ever arrived.
 *
 * A failed replacement is an expected outcome the caller handles without aborting: the invite
 * exists and was emailed, so it comes back as `replaceError` (with a sanitized log line) instead
 * of an exception that would turn into a 500 and make the admin send yet another invite.
 */
export async function finishInvite(
  input: FinishInviteInput,
  deps: FinishInviteDeps,
): Promise<FinishInviteResult> {
  let emailSent = false;
  try {
    await deps.sendInviteEmail();
    emailSent = true;
  } catch (error) {
    // non-fatal: the invite stands without its email, but the cause has to be traceable
    logger.warn('[admin/invites] Invite email not sent', getSafeErrorMetadata(error));
  }
  const result: FinishInviteResult = { expiresAt: input.invite.expiresAt, emailSent, replaced: 0 };
  if (!emailSent) {
    return result;
  }
  try {
    result.replaced = await deps.deleteOtherInvites({
      email: input.email,
      tenantId: input.tenantId,
      before: input.invite.createdAt,
    });
  } catch (error) {
    logger.error('[admin/invites] Failed to replace pending invites', getSafeErrorMetadata(error));
    result.replaceError = 'REPLACE_FAILED';
  }
  return result;
}
