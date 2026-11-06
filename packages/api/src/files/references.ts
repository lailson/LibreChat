import type { AgentMethods, FileMethods } from '@librechat/data-schemas';
import type {
  DeletedFileRecord,
  AgentReferenceCleanup,
  FileDeletionAuditDeps,
  FileDeletionAuditRequest,
} from './audit';
import { recordFileDeletions } from './audit';

export type AgentReferenceCleanupDeps = {
  removeAgentResourceFilesFromAllAgents: AgentMethods['removeAgentResourceFilesFromAllAgents'];
  logger: FileDeletionAuditDeps['logger'];
};

export type SettleDeletedFilesDeps = AgentReferenceCleanupDeps &
  FileDeletionAuditDeps & {
    findExistingFileIds: FileMethods['findExistingFileIds'];
  };

/**
 * Removes the references to files whose metadata is already gone, from every agent that holds
 * them. Saved agents are the only holders: an ephemeral agent rebuilds its resources from file
 * records on each turn, so a deleted record already keeps the file out of it.
 *
 * Fail-open, like the audit it feeds: the files are gone, so a failure here is logged and returned
 * for the audit entry rather than thrown at a caller that cannot undo the deletion.
 */
export async function removeFileAgentReferences(
  fileIds: string[],
  deps: AgentReferenceCleanupDeps,
  tenantId?: string | null,
): Promise<AgentReferenceCleanup> {
  try {
    const { attribution } = await deps.removeAgentResourceFilesFromAllAgents({
      file_ids: fileIds,
      ...(tenantId !== undefined ? { tenantId } : {}),
    });
    return { ok: true, value: { attribution } };
  } catch (error) {
    deps.logger.error('Error cleaning up orphaned agent file references', error);
    return { ok: false, error: { code: 'agent_reference_cleanup_failed' } };
  }
}

/**
 * Of the files a delete resolved but did not remove itself, those that no longer have a record:
 * another path removed the row first, or there never was one. A row that survived (another owner's)
 * is excluded. On a failed read nothing is returned, so an unknown file keeps its references.
 */
async function findRowlessFileIds(
  fileIds: string[],
  deps: SettleDeletedFilesDeps,
  tenantId?: string | null,
): Promise<string[]> {
  if (fileIds.length === 0) {
    return [];
  }
  try {
    const alive = new Set(
      await (tenantId === undefined
        ? deps.findExistingFileIds(fileIds)
        : deps.findExistingFileIds(fileIds, tenantId)),
    );
    return fileIds.filter((id) => !alive.has(id));
  } catch (error) {
    deps.logger.error('[settleDeletedFiles] could not read the unremoved files', error);
    return [];
  }
}

/**
 * Settles a delete: every resolved file that no longer has a record loses its agent references,
 * then one `file.deleted` entry per row this delete removed records the deletion and the cleanup.
 *
 * The rule is "no record, no reference": a row this call removed, and a row already gone (a
 * concurrent delete, an account wipe, a rowless request file), are cleaned; a row that survived the
 * delete keeps its references, so the trail never shows an agent losing a file that still exists.
 * Only the divergent case pays the extra read.
 */
export async function settleDeletedFiles(
  {
    req,
    files,
    resolvedFileIds,
  }: { req: FileDeletionAuditRequest; files: DeletedFileRecord[]; resolvedFileIds: string[] },
  deps: SettleDeletedFilesDeps,
): Promise<number> {
  const tenantId = req.fileDeletionCause === 'retention' ? (req.user?.tenantId ?? null) : undefined;
  const removedIds = files.map((file) => file.file_id).filter((id) => id != null && id !== '');
  const removed = new Set(removedIds);
  const rowlessIds = await findRowlessFileIds(
    resolvedFileIds.filter((id) => !removed.has(id)),
    deps,
    tenantId,
  );
  const cleanupIds = [...removedIds, ...rowlessIds];
  if (cleanupIds.length === 0) {
    return 0;
  }
  const agentReferences = await removeFileAgentReferences(cleanupIds, deps, tenantId);
  if (removedIds.length === 0) {
    return 0;
  }
  return recordFileDeletions({ req, files, deletedFileIds: removedIds, agentReferences }, deps);
}
