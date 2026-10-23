import type { FileDeletionAuditRequest } from './audit';
import { recordFileDeletions } from './audit';

const logger = { error: jest.fn() };

function makeDeps(recordAuditEntry = jest.fn().mockResolvedValue({})) {
  return { recordAuditEntry, logger };
}

function baseReq(extra: Partial<FileDeletionAuditRequest> = {}): FileDeletionAuditRequest {
  return {
    user: { id: 'user-1', name: 'Ada', tenantId: 'tenant-1' },
    ...extra,
  };
}

const FILE_A = {
  file_id: 'file-a',
  filename: 'contrato.pdf',
  bytes: 1234,
  source: 'upload',
  user: 'owner-9',
  tenantId: 'tenant-1',
};

describe('recordFileDeletions', () => {
  it('writes one file.deleted entry per deleted file, with actor, target and owner', async () => {
    const recordAuditEntry = jest.fn().mockResolvedValue({});
    await recordFileDeletions(
      { req: baseReq(), files: [FILE_A], deletedFileIds: ['file-a'] },
      makeDeps(recordAuditEntry),
    );

    expect(recordAuditEntry).toHaveBeenCalledTimes(1);
    expect(recordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'file.deleted',
        outcome: 'success',
        severity: 'info',
        actor: { type: 'user', id: 'user-1', name: 'Ada' },
        target: { type: 'file', id: 'file-a', name: 'contrato.pdf' },
        metadata: expect.objectContaining({ cause: 'request', owner: 'owner-9', bytes: 1234 }),
        tenantId: 'tenant-1',
      }),
    );
  });

  it('records only the files whose metadata was actually deleted', async () => {
    const recordAuditEntry = jest.fn().mockResolvedValue({});
    await recordFileDeletions(
      {
        req: baseReq(),
        files: [FILE_A, { file_id: 'file-b', filename: 'outro.pdf' }],
        deletedFileIds: ['file-a'],
      },
      makeDeps(recordAuditEntry),
    );

    expect(recordAuditEntry).toHaveBeenCalledTimes(1);
    expect(recordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({ target: expect.objectContaining({ id: 'file-a' }) }),
    );
  });

  it('is fail-open: an audit write failure is logged and never thrown', async () => {
    const recordAuditEntry = jest.fn().mockRejectedValue(new Error('mongo down'));
    const recorded = await recordFileDeletions(
      { req: baseReq(), files: [FILE_A], deletedFileIds: ['file-a'] },
      makeDeps(recordAuditEntry),
    );

    expect(recorded).toBe(0);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('file-a'), expect.any(Error));
  });

  it('names the schedule actor for retention sweeps and skips request context', async () => {
    const recordAuditEntry = jest.fn().mockResolvedValue({});
    await recordFileDeletions(
      {
        req: baseReq({ fileDeletionCause: 'retention' }),
        files: [FILE_A],
        deletedFileIds: ['file-a'],
      },
      makeDeps(recordAuditEntry),
    );

    expect(recordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: { type: 'schedule', name: 'file-retention-sweep' },
        metadata: expect.objectContaining({ cause: 'retention' }),
        context: undefined,
      }),
    );
  });

  it('falls back to a system actor when the request has no user id', async () => {
    const recordAuditEntry = jest.fn().mockResolvedValue({});
    await recordFileDeletions(
      { req: {}, files: [FILE_A], deletedFileIds: ['file-a'] },
      makeDeps(recordAuditEntry),
    );

    expect(recordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({ actor: { type: 'system', name: 'unknown' } }),
    );
  });

  it('does not touch the writer when nothing was deleted', async () => {
    const recordAuditEntry = jest.fn().mockResolvedValue({});
    const recorded = await recordFileDeletions(
      { req: baseReq(), files: [FILE_A], deletedFileIds: [] },
      makeDeps(recordAuditEntry),
    );

    expect(recorded).toBe(0);
    expect(recordAuditEntry).not.toHaveBeenCalled();
  });
});
