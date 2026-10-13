import type { AdminBalanceSweepReport } from '@librechat/data-schemas';

const DEFAULT_INTERVAL_MS = 60_000;

interface StartAdminBalanceSweepDependencies {
  sweepAdminBalanceOperations: () => Promise<AdminBalanceSweepReport>;
  runAsSystem: <T>(fn: () => Promise<T>) => Promise<T>;
  logger: { info: (message: string) => void; error: (message: string, error: unknown) => void };
}

/** `BALANCE_ADJUST_SWEEP_INTERVAL_MS`; 0 disables the sweeper. */
export function getAdminBalanceSweepInterval(
  raw: string | undefined = process.env.BALANCE_ADJUST_SWEEP_INTERVAL_MS,
): number {
  if (raw === undefined || raw === '') {
    return DEFAULT_INTERVAL_MS;
  }
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_INTERVAL_MS;
}

/**
 * Converges admin balance operations without depending on the client: pending operations,
 * ledger rows and audit entries (design §a, "Sweeper"). Every write it makes is conditional, so
 * several processes may run it against one database. One tick at boot, then every interval;
 * a tick that is still running is not overlapped.
 */
export function startAdminBalanceSweep({
  sweepAdminBalanceOperations,
  runAsSystem,
  logger,
}: StartAdminBalanceSweepDependencies): NodeJS.Timeout | null {
  const intervalMs = getAdminBalanceSweepInterval();
  if (intervalMs === 0) {
    logger.info('[adminBalanceSweep] Disabled by BALANCE_ADJUST_SWEEP_INTERVAL_MS=0');
    return null;
  }
  let running = false;
  const tick = async () => {
    if (running) {
      return;
    }
    running = true;
    try {
      await runAsSystem(() => sweepAdminBalanceOperations());
    } catch (error) {
      logger.error('[adminBalanceSweep] tick failed:', error);
    } finally {
      running = false;
    }
  };
  void tick();
  const interval = setInterval(tick, intervalMs);
  interval.unref?.();
  return interval;
}
