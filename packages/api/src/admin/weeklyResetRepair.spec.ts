import { getWeeklyResetRepairInterval, startWeeklyResetRepair } from './weeklyResetRepair';

const logger = { info: jest.fn(), error: jest.fn() };
const runAsSystem = <T>(fn: () => Promise<T>) => fn();

function deps(leader: boolean, repair = jest.fn(async () => ({ repaired: 1, failed: 0 }))) {
  return {
    repairWeeklyResetTransactions: repair,
    runAsSystem,
    isLeader: jest.fn(async () => leader),
    logger,
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

describe('getWeeklyResetRepairInterval', () => {
  it.each([
    [undefined, 0],
    [{ enabled: false }, 0],
    [{ enabled: true }, 600_000],
    [{ enabled: true, weekly: { repairIntervalMinutes: 3 } }, 180_000],
    [{ enabled: true, weekly: { repairIntervalMinutes: 0 } }, 0],
    [{ enabled: true, weekly: { repairIntervalMinutes: -2 } }, 0],
  ])('%j -> %d ms', (config, expected) => {
    expect(getWeeklyResetRepairInterval(config)).toBe(expected);
  });
});

describe('startWeeklyResetRepair', () => {
  it('does not schedule when disabled', () => {
    const d = deps(true);
    expect(startWeeklyResetRepair({ enabled: false }, d)).toBeNull();
    expect(d.repairWeeklyResetTransactions).not.toHaveBeenCalled();
  });

  it('runs at boot and on every interval, only on the leader', async () => {
    jest.useFakeTimers();
    const d = deps(true);
    const timer = startWeeklyResetRepair(
      { enabled: true, weekly: { repairIntervalMinutes: 1 } },
      d,
    );
    await jest.advanceTimersByTimeAsync(0);
    expect(d.repairWeeklyResetTransactions).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(d.repairWeeklyResetTransactions).toHaveBeenCalledTimes(2);
    clearInterval(timer!);
  });

  it('a follower instance never repairs', async () => {
    const d = deps(false);
    const timer = startWeeklyResetRepair({ enabled: true }, d);
    await flush();
    expect(d.isLeader).toHaveBeenCalled();
    expect(d.repairWeeklyResetTransactions).not.toHaveBeenCalled();
    clearInterval(timer!);
  });

  it('does not overlap a slow pass and survives a failing one', async () => {
    jest.useFakeTimers();
    let finish: () => void = () => undefined;
    const repair = jest
      .fn()
      .mockImplementationOnce(
        () => new Promise((resolve) => (finish = () => resolve({ repaired: 0, failed: 0 }))),
      )
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValue({ repaired: 0, failed: 0 });
    const d = deps(true, repair);
    const timer = startWeeklyResetRepair(
      { enabled: true, weekly: { repairIntervalMinutes: 1 } },
      d,
    );
    await jest.advanceTimersByTimeAsync(60_000);
    expect(repair).toHaveBeenCalledTimes(1);
    finish();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(repair).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith(
      '[weeklyResetRepair] pass failed',
      expect.any(Object),
    );
    await jest.advanceTimersByTimeAsync(60_000);
    expect(repair).toHaveBeenCalledTimes(3);
    clearInterval(timer!);
  });
});
