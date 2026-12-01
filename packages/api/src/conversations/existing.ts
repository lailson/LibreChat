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
