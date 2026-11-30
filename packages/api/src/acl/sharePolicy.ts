import { PrincipalType, ResourceType, SystemRoles } from 'librechat-data-provider';
import type { NextFunction, Response } from 'express';
import type { ServerRequest } from '~/types';

/** Resources shared by consent while share offers are on; a remote agent is its agent's offer. */
const OFFER_TYPES: ReadonlySet<string> = new Set([
  ResourceType.AGENT,
  ResourceType.REMOTE_AGENT,
  ResourceType.PROMPTGROUP,
]);

/**
 * Catalog resources whose public grant is reserved to an ADMIN while share offers are on.
 * Conversation shared links are left out on purpose: a link is public by nature (it is created
 * public, outside this route) and stays governed by the SHARED_LINKS permission alone.
 */
const ADMIN_PUBLIC_TYPES: ReadonlySet<string> = new Set([
  ...OFFER_TYPES,
  ResourceType.MCPSERVER,
  ResourceType.SKILL,
]);

type PrincipalItem = { type?: unknown } | null | undefined;

const principalTypes = (value: unknown): unknown[] =>
  Array.isArray(value) ? value.map((item) => (item as PrincipalItem)?.type) : [];

/**
 * Groups are direct grants by design — consent applies to people, not to groups — so a
 * mutation list made only of group principals keeps flowing through the legacy ACL
 * update while share offers are enabled. This includes granting a group that has no
 * ACL on the resource yet: the offer dialog does not offer groups, but the API keeps
 * the legacy semantics for callers that manage group access directly. A public grant has
 * no offer either; whether its caller may make it is decided before this check.
 */
const isDirectGrantsOnly = (value: unknown): boolean =>
  principalTypes(value).every(
    (type) => type === PrincipalType.GROUP || type === PrincipalType.PUBLIC,
  );

/**
 * Whether the update grants public access or changes its role, in any of its forms: the
 * `public` flag, a bare `publicAccessRoleId`, or a PUBLIC principal in `updated`.
 */
const grantsPublicAccess = (body: {
  updated?: unknown;
  public?: unknown;
  publicAccessRoleId?: unknown;
}): boolean =>
  body.public === true ||
  (body.public !== false && body.publicAccessRoleId !== undefined) ||
  principalTypes(body.updated).includes(PrincipalType.PUBLIC);

/**
 * While share offers are on, public sharing has no offer, so on every catalog resource (agents,
 * remote agents, prompts, MCP servers and skills) only an ADMIN may grant it or change its role,
 * in any form; the role's SHARE_PUBLIC capability is still checked upstream. What keeps the
 * admin inside its own tenant differs by type: the agent admin bypass looks the agent up in the
 * caller's tenant, while on prompts and remote agents reached with a MANAGE_* capability it is
 * the tenant isolation plugin, not the access check, that does. Unpublishing stays open to anyone who can share the resource: it only narrows
 * access. A grant to a whole role is as broad, so it is held to the same rule; on the offer types
 * it already needs an offer, like any user grant there. On the offer types, new user grants also
 * require an offer; revocations and group grants remain direct.
 */
export function enforceShareOfferPolicy(
  req: ServerRequest,
  res: Response,
  next: NextFunction,
): void {
  const resourceType = (req.params as { resourceType?: string }).resourceType ?? '';
  const body = (req.body ?? {}) as {
    updated?: unknown;
    removed?: unknown;
    public?: unknown;
    publicAccessRoleId?: unknown;
  };
  if (req.config?.config?.shareOffers?.enabled !== true || !ADMIN_PUBLIC_TYPES.has(resourceType)) {
    return next();
  }
  if (body.public !== undefined && typeof body.public !== 'boolean') {
    res.status(400).json({ error: 'INVALID_PUBLIC', message: 'public must be a boolean' });
    return;
  }
  if (grantsPublicAccess(body) && req.user?.role !== SystemRoles.ADMIN) {
    res.status(403).json({
      error: 'PUBLIC_SHARE_ADMIN_ONLY',
      message: 'Only an administrator can share this resource with everyone',
    });
    return;
  }
  if (OFFER_TYPES.has(resourceType) && !isDirectGrantsOnly(body.updated)) {
    res.status(403).json({
      error: 'SHARE_OFFER_REQUIRED',
      message: 'Use share offers to change user access; only group grants may change directly',
    });
    return;
  }
  /** A whole-role grant reaches everyone with that role, so it is as broad as a public one. */
  if (
    principalTypes(body.updated).includes(PrincipalType.ROLE) &&
    req.user?.role !== SystemRoles.ADMIN
  ) {
    res.status(403).json({
      error: 'PUBLIC_SHARE_ADMIN_ONLY',
      message: 'Only an administrator can share this resource with a whole role',
    });
    return;
  }
  return next();
}
