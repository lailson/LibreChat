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
  it('defaults to dry-run and requires separate inherited confirmation', async () => {
    const deps = createDeps();
    await runRolePolicyBackfill([], 'a', deps);
    expect(deps.reconcile).toHaveBeenLastCalledWith(
      'a',
      {},
      { dryRun: true, applyInherited: false },
    );
    await runRolePolicyBackfill(['--execute'], 'a', deps);
    expect(deps.reconcile).toHaveBeenLastCalledWith(
      'a',
      {},
      { dryRun: false, applyInherited: false },
    );
    await runRolePolicyBackfill(['--execute', '--apply-inherited'], 'a', deps);
    expect(deps.reconcile).toHaveBeenLastCalledWith(
      'a',
      {},
      { dryRun: false, applyInherited: true },
    );
  });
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
