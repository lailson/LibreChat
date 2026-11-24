import { runRolePolicyBackfill } from './rolePolicyCli';

describe('role policy backfill CLI', () => {
  const createDeps = () => ({
    connect: jest.fn(),
    disconnect: jest.fn(),
    loadPolicy: jest.fn().mockResolvedValue({}),
    reconcile: jest.fn().mockResolvedValue([]),
    log: jest.fn(),
  });
  it.each([undefined, '', '__SYSTEM__', 'bad tenant', ' x'])(
    'rejects tenant %j before connecting',
    async (tenantId) => {
      const deps = createDeps();
      await expect(runRolePolicyBackfill([], tenantId, deps)).rejects.toThrow('tenant');
      expect(deps.connect).not.toHaveBeenCalled();
    },
  );
  it('defaults to dry-run and approves inherited values key by key', async () => {
    const deps = createDeps();
    await runRolePolicyBackfill([], 'a', deps);
    expect(deps.reconcile).toHaveBeenLastCalledWith('a', {}, { dryRun: true, approved: [] });
    await runRolePolicyBackfill(['--execute'], 'a', deps);
    expect(deps.reconcile).toHaveBeenLastCalledWith('a', {}, { dryRun: false, approved: [] });
    const policy = { USER: { RUN_CODE: { USE: false } }, ADMIN: { WEB_SEARCH: { USE: true } } };
    deps.loadPolicy.mockResolvedValue(policy);
    await runRolePolicyBackfill(
      [
        '--execute',
        '--apply-inherited',
        '--only',
        'USER.RUN_CODE.USE',
        '--only=ADMIN.WEB_SEARCH.USE',
      ],
      'a',
      deps,
    );
    expect(deps.reconcile).toHaveBeenLastCalledWith('a', policy, {
      dryRun: false,
      approved: ['USER.RUN_CODE.USE', 'ADMIN.WEB_SEARCH.USE'],
    });
  });
  it.each([
    [['--execute', '--apply-inherited']],
    [['--execute', '--only', 'USER.RUN_CODE.USE']],
    [['--execute', '--apply-inherited', '--only']],
    [['--execute', '--apply-inherited', '--only', 'Custom.RUN_CODE.USE']],
    [['--execute', '--apply-inherited', '--only', 'USER.RUN_CODE']],
  ])('refuses adoption without a valid approval list: %j', async (args) => {
    const deps = createDeps();
    await expect(runRolePolicyBackfill(args, 'a', deps)).rejects.toThrow();
    expect(deps.connect).not.toHaveBeenCalled();
  });
  it('summarizes adoptions apart from differences and lists approvals already in sync', async () => {
    const deps = createDeps();
    deps.loadPolicy.mockResolvedValue({
      USER: { BOOKMARKS: { USE: true }, RUN_CODE: { USE: false }, MEMORIES: { USE: true } },
    });
    const change = { role: 'USER', before: true, after: true, ambiguous: false, applied: false };
    deps.reconcile.mockResolvedValue([
      { ...change, key: 'BOOKMARKS.USE', adoption: true },
      { ...change, key: 'RUN_CODE.USE', after: false, ambiguous: true, adoption: false },
    ]);
    // A valid key with nothing to apply (already in sync, or overridden) is not an error,
    // so re-running the same approval after it was applied stays idempotent.
    await runRolePolicyBackfill(
      ['--apply-inherited', '--only', 'USER.BOOKMARKS.USE', '--only', 'USER.MEMORIES.USE'],
      'a',
      deps,
    );
    expect(JSON.parse(deps.log.mock.calls[deps.log.mock.calls.length - 1][0])).toEqual({
      dryRun: true,
      differences: 1,
      adoptions: 1,
      applied: 0,
      ambiguous: 1,
      unmatchedApprovals: ['USER.MEMORIES.USE'],
    });
  });
  it.each([[[]], [['--execute']]])(
    'fails a mistyped approval before reconciling anything: %j',
    async (mode) => {
      const deps = createDeps();
      deps.loadPolicy.mockResolvedValue({ USER: { BOOKMARKS: { USE: true } } });
      await expect(
        runRolePolicyBackfill(
          [
            ...mode,
            '--apply-inherited',
            '--only',
            'USER.BOOKMARKS.USE',
            '--only',
            'USER.BOOKMARK.USE',
            '--only',
            'ADMIN.BOOKMARKS.USE',
          ],
          'a',
          deps,
        ),
      ).rejects.toMatchObject({
        code: 'ROLE_POLICY_UNKNOWN_APPROVALS',
        message: 'Approvals name no policy key: USER.BOOKMARK.USE, ADMIN.BOOKMARKS.USE',
      });
      expect(deps.reconcile).not.toHaveBeenCalled();
      expect(deps.disconnect).toHaveBeenCalled();
    },
  );
  it('rejects unknown flags before connecting', async () => {
    const deps = createDeps();
    await expect(runRolePolicyBackfill(['--execut'], 'a', deps)).rejects.toThrow();
    expect(deps.connect).not.toHaveBeenCalled();
  });
  it('disconnects on failure without logging diagnostics', async () => {
    const deps = createDeps();
    deps.reconcile.mockRejectedValue(new Error('private credentials'));
    await expect(runRolePolicyBackfill([], 'a', deps)).rejects.toThrow();
    expect(deps.disconnect).toHaveBeenCalled();
    expect(deps.log).not.toHaveBeenCalled();
  });
});
