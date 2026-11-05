import { ResourceType } from 'librechat-data-provider';
import type { NextFunction, Response } from 'express';
import type { ServerRequest } from '~/types';

/** Reject direct ACL mutations while share offers are enabled. */
export function enforceShareOfferPolicy(
  req: ServerRequest,
  res: Response,
  next: NextFunction,
): void {
  const resourceType = (req.params as { resourceType?: string }).resourceType;
  const body = req.body as {
    updated?: unknown;
    removed?: unknown;
    public?: boolean;
    publicAccessRoleId?: string;
  };
  if (
    req.config?.config?.shareOffers?.enabled !== true ||
    ![ResourceType.AGENT, ResourceType.REMOTE_AGENT, ResourceType.PROMPTGROUP].some(
      (type) => type === resourceType,
    )
  ) {
    return next();
  }
  if (
    (Array.isArray(body?.updated) && body.updated.length > 0) ||
    (Array.isArray(body?.removed) && body.removed.length > 0) ||
    body?.public !== undefined ||
    body?.publicAccessRoleId !== undefined
  ) {
    res.status(403).json({
      error: 'SHARE_OFFER_REQUIRED',
      message: 'Use share offers to grant access to this resource',
    });
    return;
  }
  return next();
}
