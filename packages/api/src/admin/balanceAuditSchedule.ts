import { Cron } from 'croner';
import { balanceAuditReconcileSchema } from 'librechat-data-provider';
import type { TBalanceAuditReconcileConfig } from 'librechat-data-provider';
import type { AdminBalanceAuditRequester } from '@librechat/data-schemas';
import type { BalanceAuditReconcileDeps } from './balanceAudit';
import { reconcileBalanceAuditEntries } from './balanceAudit';
import { getSafeErrorMetadata } from '~/utils/errors';

const HOUR_MS = 60 * 60_000;
/** Occurrences sampled to find the widest gap: a year of a daily cron, so the verdict does not
 *  depend on whether the boot falls near a daylight-saving change. */
const GAP_SAMPLE = 400;
/** Added to every window: a pass starts a little after its occurrence (leader election, timer),
 *  and without slack the second-long seam between two windows would go unchecked. */
export const WINDOW_SLACK_MS: number = 15 * 60_000;

/** Widest gap between upcoming occurrences, in hours: a window narrower than it leaves holes. */
function longestGapHours(job: Cron): number {
  const runs = job.nextRuns(GAP_SAMPLE);
  let widest = 0;
  for (let i = 1; i < runs.length; i++) {
    widest = Math.max(widest, runs[i].getTime() - runs[i - 1].getTime());
  }
  return widest / HOUR_MS;
}

interface ScheduleLogger {
  info: (message: string, meta?: object) => void;
  error: (message: string, meta?: object) => void;
}

export interface BalanceAuditScheduleDeps extends Omit<BalanceAuditReconcileDeps, 'clock'> {
  listAdminBalanceAuditRequesters: (query: {
    decidedSince: Date;
    decidedUntil: Date;
  }) => Promise<AdminBalanceAuditRequester[]>;
  runAsSystem: <T>(fn: () => Promise<T>) => Promise<T>;
  isLeader: () => Promise<boolean>;
  logger: ScheduleLogger;
  /** Injectable clock for deterministic tests; defaults to the system clock. */
  clock?: () => Date;
}

/** One scheduled run, counts only. A failing requester gets its own line with its opaque id. */
export interface BalanceAuditRunReport {
  decidedSince: string;
  decidedUntil: string;
  requesters: number;
  verificados: number;
  reconstruidos: number;
  ignorados: number;
  /** Applied operations the outbox still owes (`auditDue`), left for the outbox to write, as
   *  counted when the pass listed requesters; a requester that then failed adds none. */
  pulados: number;
  /** Failed operations plus requesters whose ledger read threw; the next run retries. */
  erros: number;
}

/**
 * One pass over every requester with applied operations in the window, through the same
 * `reconcileBalanceAuditEntries` the endpoint calls. The clock is frozen at the start of the pass,
 * so every requester is reconciled over the same `[decidedSince, decidedUntil]`. One requester
 * failing does not stop the others. Run it in system context.
 */
export async function runBalanceAuditReconcile(
  deps: BalanceAuditScheduleDeps,
  { windowMs }: { windowMs: number },
): Promise<BalanceAuditRunReport> {
  const decidedUntil = (deps.clock ?? (() => new Date()))();
  const decidedSince = new Date(decidedUntil.getTime() - windowMs);
  const requesters = await deps.listAdminBalanceAuditRequesters({ decidedSince, decidedUntil });
  const report: BalanceAuditRunReport = {
    decidedSince: decidedSince.toISOString(),
    decidedUntil: decidedUntil.toISOString(),
    requesters: requesters.length,
    verificados: 0,
    reconstruidos: 0,
    ignorados: 0,
    pulados: 0,
    erros: 0,
  };
  const reconcileDeps: BalanceAuditReconcileDeps = {
    listAppliedAdminBalanceAdjustments: deps.listAppliedAdminBalanceAdjustments,
    findAuditEntryByKey: deps.findAuditEntryByKey,
    recordAuditEntry: deps.recordAuditEntry,
    clock: () => decidedUntil,
  };

  for (const { requestedById, auditPending } of requesters) {
    try {
      const result = await reconcileBalanceAuditEntries(reconcileDeps, { requestedById, windowMs });
      report.pulados += auditPending;
      report.verificados += result.verificados;
      report.reconstruidos += result.reconstruidos;
      report.ignorados += result.ignorados;
      report.erros += result.erros;
    } catch (error) {
      report.erros++;
      deps.logger.error('[balanceAuditSchedule] requester reconcile failed', {
        requestedById,
        error: getSafeErrorMetadata(error),
      });
    }
  }
  return report;
}

/**
 * Fork: runs the audit reconcile on `balance.auditReconcile.schedule`, in-process, where the
 * tenant's data lives — no external timer, no new credential. Off unless `enabled` is true. Only
 * the leader runs a pass, and croner's `protect` keeps a slow pass from overlapping the next.
 * A missed occurrence is not replayed; the window's overlap with the next run covers it.
 *
 * The loader validates `librechat.yaml` but keeps the raw object, so the schema's defaults never
 * reach `appConfig`: the scheduler parses the block itself, strictly. A wrong type or range in it
 * fails the whole file at load, like any other key; what only this job can judge (a cron or
 * timezone croner refuses, a misspelt key) disables the job with an error log instead.
 */
export function startBalanceAuditSchedule(
  config: Partial<TBalanceAuditReconcileConfig> | undefined,
  deps: BalanceAuditScheduleDeps,
): Cron | null {
  if (config === undefined) {
    deps.logger.info('[balanceAuditSchedule] Disabled (no balance.auditReconcile)');
    return null;
  }
  /* Strict, and before `enabled` is read (the YAML schema strips unknown nested keys): a misspelt
     key — `enable: true` included — must not leave the job off or on defaults in silence. */
  const parsed = balanceAuditReconcileSchema.strict().safeParse(config);
  if (!parsed.success) {
    deps.logger.error('[balanceAuditSchedule] Not scheduled: invalid balance.auditReconcile', {
      issues: parsed.error.issues.map(({ path, code }) => ({ path: path.join('.'), code })),
    });
    return null;
  }
  const { enabled, schedule, timezone, windowHours } = parsed.data;
  /* Croner's seventh field is the year: such a pattern recurs for a while, then stops for good. */
  if (schedule.trim().split(/\s+/).length > 6) {
    deps.logger.error('[balanceAuditSchedule] Not scheduled: the schedule does not recur', {
      schedule,
      timezone,
    });
    return null;
  }
  if (!enabled) {
    deps.logger.info('[balanceAuditSchedule] Disabled (balance.auditReconcile.enabled is false)');
    return null;
  }
  const windowMs = windowHours * HOUR_MS + WINDOW_SLACK_MS;
  const pass = async () => {
    try {
      if (!(await deps.isLeader())) {
        return;
      }
      const report = await deps.runAsSystem(() => runBalanceAuditReconcile(deps, { windowMs }));
      if (report.erros > 0) {
        deps.logger.error('[balanceAuditSchedule] run done with errors', report);
      } else {
        deps.logger.info('[balanceAuditSchedule] run done', report);
      }
    } catch (error) {
      deps.logger.error('[balanceAuditSchedule] run failed', {
        error: getSafeErrorMetadata(error),
      });
    }
  };
  let job: Cron;
  try {
    job = new Cron(schedule, { timezone, protect: true, unref: true }, pass);
  } catch (error) {
    deps.logger.error('[balanceAuditSchedule] Not scheduled: invalid schedule or timezone', {
      schedule,
      timezone,
      error: getSafeErrorMetadata(error),
    });
    return null;
  }
  const nextRun = job.nextRun();
  if (!nextRun || job.nextRuns(2).length < 2) {
    job.stop();
    deps.logger.error('[balanceAuditSchedule] Not scheduled: the schedule does not recur', {
      schedule,
      timezone,
    });
    return null;
  }
  /* A year of occurrences costs ~0.2 s of CPU: checked after the boot path, not on it. */
  setImmediate(() => {
    const gapHours = longestGapHours(job);
    /* A run reaches back one window; covering one skipped run (a restart at 04:00) takes two gaps. */
    if (windowHours < 2 * gapHours) {
      deps.logger.error('[balanceAuditSchedule] windowHours does not cover one missed run', {
        schedule,
        windowHours,
        gapHours,
      });
    }
  }).unref();
  deps.logger.info('[balanceAuditSchedule] Scheduled', {
    schedule,
    timezone,
    windowHours,
    nextRun: nextRun.toISOString(),
  });
  return job;
}
