import { getAdminBalanceSweepInterval, startAdminBalanceSweep } from './balanceAdjustmentsSweep';

describe('startAdminBalanceSweep', () => {
  const logger = { info: jest.fn(), error: jest.fn() };
  const runAsSystem = <T>(fn: () => Promise<T>) => fn();

  afterEach(() => {
    jest.useRealTimers();
    delete process.env.BALANCE_ADJUST_SWEEP_INTERVAL_MS;
  });

  it('reads the interval, 60s by default, 0 disables', () => {
    expect(getAdminBalanceSweepInterval(undefined)).toBe(60_000);
    expect(getAdminBalanceSweepInterval('5000')).toBe(5000);
    expect(getAdminBalanceSweepInterval('0')).toBe(0);
    expect(getAdminBalanceSweepInterval('abc')).toBe(60_000);
  });

  it('ticks at boot and on the interval, never overlapping, and survives a failing tick', async () => {
    jest.useFakeTimers();
    process.env.BALANCE_ADJUST_SWEEP_INTERVAL_MS = '1000';
    let resolveTick: () => void = () => undefined;
    const sweep = jest
      .fn()
      .mockImplementationOnce(() => new Promise((resolve) => (resolveTick = () => resolve({}))))
      .mockRejectedValueOnce(new Error('tick down'))
      .mockResolvedValue({});

    const timer = startAdminBalanceSweep({
      sweepAdminBalanceOperations: sweep,
      runAsSystem,
      logger,
    });
    expect(sweep).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1000);
    expect(sweep).toHaveBeenCalledTimes(1);

    resolveTick();
    await jest.advanceTimersByTimeAsync(1000);
    expect(sweep).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith(
      '[adminBalanceSweep] tick failed:',
      expect.any(Error),
    );
    await jest.advanceTimersByTimeAsync(1000);
    expect(sweep).toHaveBeenCalledTimes(3);
    clearInterval(timer as NodeJS.Timeout);
  });

  it('is disabled with interval 0', () => {
    process.env.BALANCE_ADJUST_SWEEP_INTERVAL_MS = '0';
    const sweep = jest.fn();
    expect(
      startAdminBalanceSweep({ sweepAdminBalanceOperations: sweep, runAsSystem, logger }),
    ).toBeNull();
    expect(sweep).not.toHaveBeenCalled();
  });
});
