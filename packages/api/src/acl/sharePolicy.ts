import { PrincipalType, ResourceType } from 'librechat-data-provider';
import type { NextFunction, Response } from 'express';
import type { ServerRequest } from '~/types';

/**
 * Groups are direct grants by design — consent applies to people, not to groups — so a
 * mutation list made only of group principals keeps flowing through the legacy ACL
 * update while share offers are enabled. This includes granting a group that has no
 * ACL on the resource yet: the offer dialog does not offer groups, but the API keeps
 * the legacy semantics for callers that manage group access directly.
 */
const isGroupsOnlyOrAbsent = (value: unknown): boolean =>
  !Array.isArray(value) ||
  value.every(
    (item) => (item as { type?: unknown } | null | undefined)?.type === PrincipalType.GROUP,
  );

/** Reject direct ACL mutations while share offers are enabled, except group grants. */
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
    !isGroupsOnlyOrAbsent(body?.updated) ||
    !isGroupsOnlyOrAbsent(body?.removed) ||
    body?.public !== undefined ||
    body?.publicAccessRoleId !== undefined
  ) {
    res.status(403).json({
      error: 'SHARE_OFFER_REQUIRED',
      message: 'Use share offers to change user access; only group grants may change directly',
    });
    return;
  }
  return next();
}
