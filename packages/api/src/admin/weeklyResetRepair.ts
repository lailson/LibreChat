import { getSafeErrorMetadata } from '~/utils/errors';

const MINUTE_MS = 60_000;
export const DEFAULT_WEEKLY_RESET_REPAIR_MINUTES = 10;

interface RepairLogger {
  info: (message: string, meta?: object) => void;
  error: (message: string, meta?: object) => void;
}

export interface WeeklyResetRepairDeps {
  repairWeeklyResetTransactions: (request?: {
    limit?: number;
  }) => Promise<{ repaired: number; failed: number }>;
  runAsSystem: <T>(fn: () => Promise<T>) => Promise<T>;
  isLeader: () => Promise<boolean>;
  logger: RepairLogger;
}

/** The slice of `balance` this job reads; the YAML loader keeps the raw object, without defaults. */
export interface WeeklyResetRepairConfig {
  enabled?: boolean;
  weekly?: { repairIntervalMinutes?: number };
}

export function getWeeklyResetRepairInterval(config: WeeklyResetRepairConfig | undefined): number {
  if (config?.enabled !== true) {
    return 0;
  }
  const minutes = config.weekly?.repairIntervalMinutes ?? DEFAULT_WEEKLY_RESET_REPAIR_MINUTES;
  return Number.isSafeInteger(minutes) && minutes > 0 ? minutes * MINUTE_MS : 0;
}

/**
 * Fork: replays weekly-reset ledger rows that a reset or a rollover could not write. Every write
 * of the repair is an idempotent upsert keyed by the reset's transaction id, so overlapping runs
 * cannot duplicate a row; only the leader runs a pass anyway, and a pass still running is not
 * overlapped in this process. One pass at boot, then every `balance.weekly.repairIntervalMinutes`
 * (default 10; 0 or balance disabled turns it off).
 */
export function startWeeklyResetRepair(
  config: WeeklyResetRepairConfig | undefined,
  deps: WeeklyResetRepairDeps,
): NodeJS.Timeout | null {
  const intervalMs = getWeeklyResetRepairInterval(config);
  if (intervalMs === 0) {
    deps.logger.info('[weeklyResetRepair] Disabled');
    return null;
  }
  let running = false;
  const pass = async () => {
    if (running) {
      return;
    }
    running = true;
    try {
      if (!(await deps.isLeader())) {
        return;
      }
      const report = await deps.runAsSystem(() => deps.repairWeeklyResetTransactions());
      if (report.failed > 0) {
        deps.logger.error('[weeklyResetRepair] pass done with failures', report);
      } else if (report.repaired > 0) {
        deps.logger.info('[weeklyResetRepair] pass done', report);
      }
    } catch (error) {
      deps.logger.error('[weeklyResetRepair] pass failed', { error: getSafeErrorMetadata(error) });
    } finally {
      running = false;
    }
  };
  void pass();
  const interval = setInterval(pass, intervalMs);
  interval.unref?.();
  return interval;
}
