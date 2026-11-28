import { logger } from '@librechat/data-schemas';
import {
  SystemRoles,
  ResourceType,
  PermissionBits,
  isMessageFileUpload,
  isEphemeralAgentId,
} from 'librechat-data-provider';
import type { IUser, SystemCapability } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { Types } from 'mongoose';
import type { ServerRequest } from '~/types';
import { hasManageAgentsCapability } from '~/agents/reads';

export type AgentUploadAuthResult =
  | { allowed: true }
  | { allowed: false; status: number; error: string; message: string };

export interface AgentUploadAuthParams {
  userId: string;
  userRole: string;
  agentId?: string;
  toolResource?: string | null;
  messageFile?: boolean | string;
}

export interface AgentUploadAuthDeps {
  getAgent: (params: { id: string }) => Promise<{
    _id: string | Types.ObjectId;
    author?: string | Types.ObjectId | null;
  } | null>;
  checkPermission: (params: {
    userId: string;
    role: string;
    resourceType: ResourceType;
    resourceId: string | Types.ObjectId;
    requiredPermission: number;
  }) => Promise<boolean>;
}

export async function checkAgentUploadAuth(
  params: AgentUploadAuthParams,
  deps: AgentUploadAuthDeps,
): Promise<AgentUploadAuthResult> {
  const { userId, userRole, agentId, messageFile } = params;
  const { getAgent, checkPermission } = deps;

  const isMessageAttachment = isMessageFileUpload(messageFile);
  /* Any permanent upload against an agent can mutate that agent's resources, so it needs
   * edit permission whether or not the request names a tool resource: unified uploads
   * omit it and are promoted to a context resource during processing. A message
   * attachment belongs to the conversation rather than the agent, so it needs only the
   * access a conversation already implies, but it cannot skip the check outright: the
   * upload is validated under the named agent's provider, and those responses describe a
   * record the caller may not be allowed to see. */
  /* An ephemeral id names no stored agent, so there is no record to authorize against and
   * none for the provider resolution to read either. Requiring view access there refuses
   * every attachment in an ephemeral conversation. Saved ids keep the check. */
  if (!agentId || (isMessageAttachment && isEphemeralAgentId(agentId))) {
    return { allowed: true };
  }
  const requiredPermission = isMessageAttachment ? PermissionBits.VIEW : PermissionBits.EDIT;

  /* Privilege can waive an ACL check, but it cannot make a missing agent valid. */
  const agent = await getAgent({ id: agentId });
  if (!agent) {
    return { allowed: false, status: 404, error: 'Not Found', message: 'Agent not found' };
  }

  if (userRole === SystemRoles.ADMIN) {
    return { allowed: true };
  }

  if (agent.author?.toString() === userId) {
    return { allowed: true };
  }

  const hasPermission = await checkPermission({
    userId,
    role: userRole,
    resourceType: ResourceType.AGENT,
    resourceId: agent._id,
    requiredPermission,
  });

  if (hasPermission) {
    return { allowed: true };
  }

  logger.warn(
    `[agentUploadAuth] User ${userId} denied upload to agent ${agentId} (insufficient permissions)`,
  );
  return {
    allowed: false,
    status: 403,
    error: 'Forbidden',
    message: 'Insufficient permissions to upload files to this agent',
  };
}

export interface AgentFilesAccessDeps {
  checkPermission: (params: {
    userId: string;
    role?: string;
    resourceType: ResourceType;
    resourceId: string | Types.ObjectId;
    requiredPermission: number;
  }) => Promise<boolean>;
  hasCapability: (user: IUser, capability: SystemCapability) => Promise<boolean>;
}

export interface AgentFilesAgent {
  _id: string | Types.ObjectId;
  author?: string | Types.ObjectId | null;
  tenantId?: string | null;
}

/** Tenant values that mean "no tenant": a missing field, a stored `null` or an empty string. */
const ABSENT_TENANT_VALUES: ReadonlyArray<null | ''> = [null, ''];

/**
 * Whether two records belong to the same tenant, any absent tenant (missing, `null` or `''`)
 * matching only another absent one. Without strict isolation the request context may carry
 * no tenant, so a cross-tenant bypass has to compare the records themselves instead of
 * trusting the scope.
 */
export function isSameTenant(a?: string | null, b?: string | null): boolean {
  return (a || null) === (b || null);
}

/**
 * Explicit tenant clause for files reached through an agent, with the same notion of absence
 * as {@link isSameTenant}: the agent's own tenant, or for an untenanted agent every file whose
 * tenant is missing, `null` or `''` (a `null` in `$in` also matches the missing field). It
 * matters when the request has no scope or a permissive one; when a scope exists the
 * isolation plugin's `where({ tenantId })` replaces this key with the scope's tenant.
 */
export function agentTenantFileFilter(agent: Pick<AgentFilesAgent, 'tenantId'>): {
  tenantId: string | { $in: Array<null | ''> };
} {
  return { tenantId: agent.tenantId || { $in: [...ABSENT_TENANT_VALUES] } };
}

/**
 * Whether the caller may list and unlink the files attached to an agent it is editing: the
 * agent's author, an EDIT grant on it, or the agent-management capability — the criterion the
 * agent edit routes apply, so the builder never opens an agent whose files it then cannot
 * list or remove. The capability waives the per-agent grant only inside the caller's own
 * tenant: a global grant held by an account of another tenant, or by one with no tenant,
 * never reaches a tenant's agent.
 * `user.role` is passed through untouched: an absent role lets the ACL resolve it itself.
 */
export async function canManageAgentFiles(
  user: IUser,
  agent: AgentFilesAgent,
  deps: AgentFilesAccessDeps,
): Promise<boolean> {
  if (agent.author?.toString() === user.id) {
    return true;
  }

  const hasPermission = await deps.checkPermission({
    userId: user.id,
    role: user.role,
    resourceType: ResourceType.AGENT,
    resourceId: agent._id,
    requiredPermission: PermissionBits.EDIT,
  });
  if (hasPermission) {
    return true;
  }
  if (!isSameTenant(user.tenantId, agent.tenantId)) {
    return false;
  }
  return await hasManageAgentsCapability(user, deps);
}

/**
 * Fields the agent files listing may return. Editors and capability holders see files other
 * people uploaded, so the listing names them and nothing more: no `filepath` (on S3 a signed
 * URL that reads the object past the file-access check), `storageKey`, `user`, `metadata` or
 * `text`. Content stays behind the download route and its own access check.
 */
export const AGENT_FILE_LIST_FIELDS = [
  'file_id',
  'filename',
  'type',
  'bytes',
  'source',
  'context',
  'embedded',
  'width',
  'height',
  'createdAt',
  'updatedAt',
] as const;

/** Inclusion projection for {@link AGENT_FILE_LIST_FIELDS}; `_id` is excluded explicitly. */
export const AGENT_FILE_LIST_PROJECTION: Readonly<Record<string, 0 | 1>> = Object.freeze({
  _id: 0,
  ...Object.fromEntries(AGENT_FILE_LIST_FIELDS.map((field) => [field, 1])),
});

/** @returns true if denied (response already sent), false if allowed */
export async function verifyAgentUploadPermission({
  req,
  res,
  metadata,
  getAgent,
  checkPermission,
  hasUploadBypass,
}: {
  req: ServerRequest;
  res: Response;
  /** The posted body: `agent_id` is untrusted until checked below, since a repeated
   *  multipart field or a JSON body can carry any shape. */
  metadata: { agent_id?: unknown; tool_resource?: string | null; message_file?: boolean | string };
  getAgent: AgentUploadAuthDeps['getAgent'];
  checkPermission: AgentUploadAuthDeps['checkPermission'];
  /** Global capability that permits agent writes regardless of the per-agent grant. Held
   *  here rather than at each route so the two upload routes cannot answer differently. */
  hasUploadBypass?: () => Promise<boolean>;
}): Promise<boolean> {
  const agentId = metadata.agent_id;
  if (agentId != null && typeof agentId !== 'string') {
    res.status(400).json({ error: 'Bad Request', message: 'agent_id must be a single string' });
    return true;
  }
  const user = req.user as IUser;
  const result = await checkAgentUploadAuth(
    {
      userId: user.id,
      userRole: user.role ?? '',
      agentId: agentId ?? undefined,
      toolResource: metadata.tool_resource,
      messageFile: metadata.message_file,
    },
    { getAgent, checkPermission },
  );

  if (!result.allowed) {
    /* The capability waives the per-agent grant, not the agent's existence. */
    if (result.status !== 404 && hasUploadBypass) {
      try {
        if (await hasUploadBypass()) {
          return false;
        }
      } catch (error) {
        logger.warn('[agentUploadAuth] capability check failed, denying bypass:', error);
      }
    }
    res.status(result.status).json({ error: result.error, message: result.message });
    return true;
  }
  return false;
}
