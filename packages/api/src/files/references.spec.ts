import { removeFileAgentReferences, settleDeletedFiles } from './references';

const cleanupResult = (byFile: Record<string, string[]>) => ({
  matchedCount: Object.keys(byFile).length,
  modifiedCount: Object.keys(byFile).length,
  attribution: { ok: true as const, value: byFile },
});

function settleDeps({
  byFile = {},
  surviving = [],
}: { byFile?: Record<string, string[]>; surviving?: string[] } = {}) {
  return {
    removeAgentResourceFilesFromAllAgents: jest.fn().mockResolvedValue(cleanupResult(byFile)),
    recordAuditEntry: jest.fn().mockResolvedValue({}),
    findExistingFileIds: jest.fn().mockResolvedValue(surviving),
    logger: { error: jest.fn() },
  };
}

describe('removeFileAgentReferences', () => {
  it('returns the agents named by the cleanup', async () => {
    const removeAgentResourceFilesFromAllAgents = jest
      .fn()
      .mockResolvedValue(cleanupResult({ 'file-a': ['agent_x'] }));
    const logger = { error: jest.fn() };

    const result = await removeFileAgentReferences(['file-a'], {
      removeAgentResourceFilesFromAllAgents,
      logger,
    });

    expect(removeAgentResourceFilesFromAllAgents).toHaveBeenCalledWith({ file_ids: ['file-a'] });
    expect(result).toEqual({
      ok: true,
      value: { attribution: { ok: true, value: { 'file-a': ['agent_x'] } } },
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('turns a cleanup failure into a coded result instead of throwing', async () => {
    const logger = { error: jest.fn() };

    const result = await removeFileAgentReferences(['file-a'], {
      removeAgentResourceFilesFromAllAgents: jest.fn().mockRejectedValue(new Error('db down')),
      logger,
    });

    expect(result).toEqual({ ok: false, error: { code: 'agent_reference_cleanup_failed' } });
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});

describe('settleDeletedFiles', () => {
  it('cleans and audits the removed rows without reading files again', async () => {
    const deps = settleDeps({ byFile: { 'file-a': ['agent_x'] } });

    const recorded = await settleDeletedFiles(
      {
        req: { user: { id: 'user-1' } },
        files: [{ file_id: 'file-a', user: 'user-1' }],
        resolvedFileIds: ['file-a'],
      },
      deps,
    );

    expect(recorded).toBe(1);
    expect(deps.findExistingFileIds).not.toHaveBeenCalled();
    expect(deps.removeAgentResourceFilesFromAllAgents).toHaveBeenCalledWith({
      file_ids: ['file-a'],
    });
    expect(deps.recordAuditEntry.mock.calls[0][0].metadata).toEqual(
      expect.objectContaining({ agentCleanup: 'cleaned', agentRefs: 1, agentObjectIds: 'agent_x' }),
    );
  });

  it('also cleans a resolved file whose row was already gone, but audits only its own rows', async () => {
    const deps = settleDeps();

    const recorded = await settleDeletedFiles(
      {
        req: { user: { id: 'user-1' } },
        files: [{ file_id: 'file-a', user: 'user-1' }],
        resolvedFileIds: ['file-a', 'file-gone'],
      },
      deps,
    );

    expect(deps.findExistingFileIds).toHaveBeenCalledWith(['file-gone']);
    expect(deps.removeAgentResourceFilesFromAllAgents).toHaveBeenCalledWith({
      file_ids: ['file-a', 'file-gone'],
    });
    expect(recorded).toBe(1);
    expect(deps.recordAuditEntry).toHaveBeenCalledTimes(1);
  });

  it('keeps the references of a resolved file whose row survived', async () => {
    const deps = settleDeps({ surviving: ['file-alive'] });

    await settleDeletedFiles(
      {
        req: { user: { id: 'user-1' } },
        files: [{ file_id: 'file-a', user: 'user-1' }],
        resolvedFileIds: ['file-a', 'file-alive'],
      },
      deps,
    );

    expect(deps.removeAgentResourceFilesFromAllAgents).toHaveBeenCalledWith({
      file_ids: ['file-a'],
    });
  });

  it('keeps the references of unremoved files when it cannot tell whether they exist', async () => {
    const deps = settleDeps();
    deps.findExistingFileIds.mockRejectedValueOnce(new Error('db down'));

    await settleDeletedFiles(
      {
        req: { user: { id: 'user-1' } },
        files: [{ file_id: 'file-a', user: 'user-1' }],
        resolvedFileIds: ['file-a', 'file-unknown'],
      },
      deps,
    );

    expect(deps.removeAgentResourceFilesFromAllAgents).toHaveBeenCalledWith({
      file_ids: ['file-a'],
    });
    expect(deps.logger.error).toHaveBeenCalledTimes(1);
  });

  it('cleans a rowless file even when the delete removed no row, with no audit entry', async () => {
    const deps = settleDeps();

    const recorded = await settleDeletedFiles(
      { req: {}, files: [], resolvedFileIds: ['file-gone'] },
      deps,
    );

    expect(recorded).toBe(0);
    expect(deps.removeAgentResourceFilesFromAllAgents).toHaveBeenCalledWith({
      file_ids: ['file-gone'],
    });
    expect(deps.recordAuditEntry).not.toHaveBeenCalled();
  });

  it('does nothing when nothing was resolved', async () => {
    const deps = settleDeps();

    const recorded = await settleDeletedFiles({ req: {}, files: [], resolvedFileIds: [] }, deps);

    expect(recorded).toBe(0);
    expect(deps.findExistingFileIds).not.toHaveBeenCalled();
    expect(deps.removeAgentResourceFilesFromAllAgents).not.toHaveBeenCalled();
  });
});
