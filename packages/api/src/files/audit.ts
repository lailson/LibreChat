import type {
  IAuditLog,
  AuditActor,
  RecordAuditEntryInput,
  RecordAuditEntryOptions,
} from '@librechat/data-schemas';
import type { ServerRequest } from '~/types/http';

/** Why a file left storage: a request on someone's behalf, or the retention sweep. */
export type FileDeletionCause = 'request' | 'retention';

/** The fields of a deleted file record the audit entry keeps, already normalized to strings. */
export type DeletedFileRecord = {
  file_id: string;
  filename?: string;
  bytes?: number;
  source?: string;
  user?: string | { toString(): string } | null;
  tenantId?: string;
};

export type FileDeletionAuditRequest = Partial<Pick<ServerRequest, 'headers' | 'ip' | 'socket'>> & {
  user?: {
    id?: string;
    name?: string;
    username?: string;
    email?: string;
    tenantId?: string;
  };
  /** Set by non-request callers (the retention sweep) so the entry names the right actor. */
  fileDeletionCause?: FileDeletionCause;
};

export type FileDeletionAuditDeps = {
  recordAuditEntry: (
    input: RecordAuditEntryInput,
    options?: RecordAuditEntryOptions,
  ) => Promise<IAuditLog | null>;
  logger: { error: (message: string, error?: unknown) => void };
};

const RETENTION_ACTOR: AuditActor = { type: 'schedule', name: 'file-retention-sweep' };

function resolveActor(req: FileDeletionAuditRequest): AuditActor {
  if (req.fileDeletionCause === 'retention') {
    return RETENTION_ACTOR;
  }
  const user = req.user;
  const id = user?.id?.toString();
  if (!id) {
    return { type: 'system', name: 'unknown' };
  }
  /* Opaque identification only: the audit log is immutable, so no personal data
     (name, username, e-mail) may reach it. The schema requires a display name, so
     the stable id doubles as one — accountability stays traceable, nothing human
     is persisted. */
  return { type: 'user', id, name: id };
}

/**
 * Appends one `file.deleted` entry per file whose metadata was removed, so a missing file can be
 * traced to who deleted it and when. One entry per file keeps the target id filterable.
 *
 * Fail-open by contract: the files are already gone when this runs, so an audit failure is logged
 * and never reaches the caller — it cannot undo or fail the deletion it describes.
 */
export async function recordFileDeletions(
  {
    req,
    files,
    deletedFileIds,
  }: {
    req: FileDeletionAuditRequest;
    files: DeletedFileRecord[];
    deletedFileIds: string[];
  },
  deps: FileDeletionAuditDeps,
): Promise<number> {
  if (deletedFileIds.length === 0) {
    return 0;
  }
  const deleted = new Set(deletedFileIds);
  const actor = resolveActor(req);
  const cause: FileDeletionCause = req.fileDeletionCause ?? 'request';
  /* Minimal correlation context: no IP or user agent — both are personal data
     persisted immutably (LGPD). requestId alone ties the entry to the request log. */
  const context =
    cause === 'request'
      ? {
          requestId:
            req.headers?.['x-request-id']?.split(',')[0]?.trim() ||
            req.headers?.['x-correlation-id']?.split(',')[0]?.trim() ||
            req.headers?.['x-request-id'] ||
            undefined,
        }
      : undefined;
  let recorded = 0;

  for (const file of files) {
    if (!deleted.has(file.file_id)) {
      continue;
    }
    deleted.delete(file.file_id);
    try {
      const entry = await deps.recordAuditEntry({
        action: 'file.deleted',
        outcome: 'success',
        severity: 'info',
        actor,
        target: { type: 'file', id: file.file_id },
        metadata: {
          cause,
          owner: file.user?.toString() ?? null,
          bytes: file.bytes ?? null,
          source: file.source ?? null,
        },
        context,
        tenantId: file.tenantId,
        idempotencyKey: `file.deleted:${file.file_id}`,
      });
      if (entry) {
        recorded++;
      }
    } catch (error) {
      deps.logger.error(`[recordFileDeletions] Audit write failed for ${file.file_id}`, error);
    }
  }
  return recorded;
}
