import type { NextFunction, Request, Response } from 'express';

type ResolvedRequest = Request & { resolvedConversation?: unknown };

/**
 * For routes that change a conversation the caller already has, after `validateConvoAccess`: it
 * sets `resolvedConversation` to `null` when the ID matches nothing of the caller's tenant, and
 * leaves it unset on a cached access grant. A `null` answers 404 instead of letting a save upsert
 * an empty conversation under someone else's ID.
 */
export function requireExistingConversation(
  req: ResolvedRequest,
  res: Response,
  next: NextFunction,
): void {
  if (req.resolvedConversation === null) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  next();
}

/** The id a conversation request targets, or why it has none that can be trusted. */
export type ConversationTarget =
  | { ok: true; conversationId?: string }
  | { ok: false; code: 'CONVERSATION_ID_MISMATCH' };

/**
 * Conversation routes read their id from `conversationId` or `arg.conversationId`. Access is
 * checked on one and the handler may write the other, so a body naming two different ids is
 * refused: otherwise a caller passes the check with its own id and writes someone else's.
 */
export function getConversationTarget(body: unknown): ConversationTarget {
  const fields = (body ?? {}) as { conversationId?: unknown; arg?: { conversationId?: unknown } };
  const top = fields.conversationId;
  const nested = fields.arg?.conversationId;
  if (top != null && nested != null && top !== nested) {
    return { ok: false, code: 'CONVERSATION_ID_MISMATCH' };
  }
  const id = top ?? nested;
  return { ok: true, conversationId: typeof id === 'string' ? id : undefined };
}
