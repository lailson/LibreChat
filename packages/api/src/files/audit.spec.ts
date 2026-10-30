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

  it('takes the request id from a repeated header instead of throwing', async () => {
    const recordAuditEntry = jest.fn().mockResolvedValue({});
    const recorded = await recordFileDeletions(
      {
        req: baseReq({ headers: { 'x-request-id': ['req-1, proxy', 'req-2'] } }),
        files: [FILE_A],
        deletedFileIds: ['file-a'],
      },
      makeDeps(recordAuditEntry),
    );

    expect(recorded).toBe(1);
    expect(recordAuditEntry.mock.calls[0][0].context).toEqual({ requestId: 'req-1' });
  });

  it('skips empty tokens when picking the request id', async () => {
    const recordAuditEntry = jest.fn().mockResolvedValue({});
    await recordFileDeletions(
      {
        req: baseReq({ headers: { 'x-request-id': ' , req-2' } }),
        files: [FILE_A],
        deletedFileIds: ['file-a'],
      },
      makeDeps(recordAuditEntry),
    );

    expect(recordAuditEntry.mock.calls[0][0].context).toEqual({ requestId: 'req-2' });
  });

  describe('agent reference cleanup', () => {
    const FILE_B = { file_id: 'file-b', user: 'owner-9', tenantId: 'tenant-1' };

    it('records, per file, the agents that lost the reference', async () => {
      const recordAuditEntry = jest.fn().mockResolvedValue({});
      await recordFileDeletions(
        {
          req: baseReq(),
          files: [FILE_A, FILE_B],
          deletedFileIds: ['file-a', 'file-b'],
          agentReferences: {
            ok: true,
            value: { attribution: { ok: true, value: { 'file-a': ['agent_x', 'agent_y'] } } },
          },
        },
        makeDeps(recordAuditEntry),
      );

      const byTarget = Object.fromEntries(
        recordAuditEntry.mock.calls.map(([entry]) => [entry.target.id, entry.metadata]),
      );
      expect(byTarget['file-a']).toEqual(
        expect.objectContaining({
          agentCleanup: 'cleaned',
          agentRefs: 2,
          agentObjectIds: 'agent_x,agent_y',
        }),
      );
      expect(byTarget['file-b']).toEqual(
        expect.objectContaining({ agentCleanup: 'cleaned', agentRefs: 0, agentObjectIds: null }),
      );
    });

    it('records a failed cleanup so the orphan is visible in the trail', async () => {
      const recordAuditEntry = jest.fn().mockResolvedValue({});
      await recordFileDeletions(
        {
          req: baseReq(),
          files: [FILE_A],
          deletedFileIds: ['file-a'],
          agentReferences: { ok: false, error: { code: 'agent_reference_cleanup_failed' } },
        },
        makeDeps(recordAuditEntry),
      );

      expect(recordAuditEntry.mock.calls[0][0].metadata).toEqual(
        expect.objectContaining({ agentCleanup: 'failed', agentRefs: null, agentObjectIds: null }),
      );
    });

    it('caps the written agent ids while keeping the full count', async () => {
      const recordAuditEntry = jest.fn().mockResolvedValue({});
      const many = Array.from({ length: 25 }, (_, i) => `agent_${i}`);
      await recordFileDeletions(
        {
          req: baseReq(),
          files: [FILE_A],
          deletedFileIds: ['file-a'],
          agentReferences: {
            ok: true,
            value: { attribution: { ok: true, value: { 'file-a': many } } },
          },
        },
        makeDeps(recordAuditEntry),
      );

      const metadata = recordAuditEntry.mock.calls[0][0].metadata;
      expect(metadata.agentRefs).toBe(25);
      expect(metadata.agentObjectIds.split(',')).toEqual(many.slice(0, 20));
    });

    it('records an unknown attribution as null, not as zero agents', async () => {
      const recordAuditEntry = jest.fn().mockResolvedValue({});
      await recordFileDeletions(
        {
          req: baseReq(),
          files: [FILE_A],
          deletedFileIds: ['file-a'],
          agentReferences: {
            ok: true,
            value: { attribution: { ok: false, error: { code: 'attribution_read_failed' } } },
          },
        },
        makeDeps(recordAuditEntry),
      );

      expect(recordAuditEntry.mock.calls[0][0].metadata).toEqual(
        expect.objectContaining({ agentCleanup: 'cleaned', agentRefs: null, agentObjectIds: null }),
      );
    });

    it('reads only the files the cleanup named, not inherited keys', async () => {
      const recordAuditEntry = jest.fn().mockResolvedValue({});
      await recordFileDeletions(
        {
          req: baseReq(),
          files: [{ file_id: 'constructor' }],
          deletedFileIds: ['constructor'],
          agentReferences: { ok: true, value: { attribution: { ok: true, value: {} } } },
        },
        makeDeps(recordAuditEntry),
      );

      expect(recordAuditEntry.mock.calls[0][0].metadata).toEqual(
        expect.objectContaining({ agentCleanup: 'cleaned', agentRefs: 0, agentObjectIds: null }),
      );
    });

    it('adds no cleanup fields when the caller ran no cleanup', async () => {
      const recordAuditEntry = jest.fn().mockResolvedValue({});
      await recordFileDeletions(
        { req: baseReq(), files: [FILE_A], deletedFileIds: ['file-a'] },
        makeDeps(recordAuditEntry),
      );

      expect(recordAuditEntry.mock.calls[0][0].metadata).not.toHaveProperty('agentCleanup');
    });
  });
});
