import { PrincipalType, ResourceType, SystemRoles } from 'librechat-data-provider';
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

/**
 * Require offers for new user grants; revocations and group grants remain direct. Public
 * sharing has no offer, so while offers are on only an ADMIN may grant it or change its role
 * (the role's SHARE_PUBLIC capability is still checked upstream, and the resource access
 * check before this keeps the admin inside its own tenant). Unpublishing stays open to anyone
 * who can share the resource: it only narrows access.
 */
export function enforceShareOfferPolicy(
  req: ServerRequest,
  res: Response,
  next: NextFunction,
): void {
  const resourceType = (req.params as { resourceType?: string }).resourceType;
  const body = req.body as {
    updated?: unknown;
    removed?: unknown;
    public?: unknown;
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
  if (body?.public !== undefined && typeof body.public !== 'boolean') {
    res.status(400).json({ error: 'INVALID_PUBLIC', message: 'public must be a boolean' });
    return;
  }
  if (!isGroupsOnlyOrAbsent(body?.updated)) {
    res.status(403).json({
      error: 'SHARE_OFFER_REQUIRED',
      message: 'Use share offers to change user access; only group grants may change directly',
    });
    return;
  }
  const grantsPublic =
    body?.public === true || (body?.public !== false && body?.publicAccessRoleId !== undefined);
  if (grantsPublic && req.user?.role !== SystemRoles.ADMIN) {
    res.status(403).json({
      error: 'PUBLIC_SHARE_ADMIN_ONLY',
      message: 'Only an administrator can share this resource with everyone',
    });
    return;
  }
  return next();
}
