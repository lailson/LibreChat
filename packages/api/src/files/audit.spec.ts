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
        actor: { type: 'user', id: 'user-1', name: 'user-1' },
        target: { type: 'file', id: 'file-a' },
        metadata: expect.objectContaining({ cause: 'request', owner: 'owner-9', bytes: 1234 }),
        tenantId: 'tenant-1',
        idempotencyKey: 'file.deleted:file-a',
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

  it('never persists personal data: no name/e-mail in the actor, no ip/user-agent in the context', async () => {
    const recordAuditEntry = jest.fn().mockResolvedValue({});
    await recordFileDeletions(
      {
        req: {
          user: { id: 'user-1', name: 'Ada', username: 'ada', email: 'ada@x.io', tenantId: 't1' },
          headers: { 'x-forwarded-for': '203.0.113.9', 'user-agent': 'SecretAgent/1.0' },
          ip: '203.0.113.9',
        },
        files: [FILE_A],
        deletedFileIds: ['file-a'],
      },
      makeDeps(recordAuditEntry),
    );

    const entry = recordAuditEntry.mock.calls[0][0];
    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain('Ada');
    expect(serialized).not.toContain('ada@x.io');
    expect(serialized).not.toContain('203.0.113.9');
    expect(serialized).not.toContain('SecretAgent');
    expect(entry.actor).toEqual({ type: 'user', id: 'user-1', name: 'user-1' });
    expect(entry.actor.name).not.toBe('Ada');
    expect(entry.context).toEqual({ requestId: undefined });
  });
});
