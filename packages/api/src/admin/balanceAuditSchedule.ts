import { Cron } from 'croner';
import {
  DEFAULT_BALANCE_AUDIT_RECONCILE_SCHEDULE,
  DEFAULT_BALANCE_AUDIT_RECONCILE_TIMEZONE,
  DEFAULT_BALANCE_AUDIT_RECONCILE_WINDOW_HOURS,
} from 'librechat-data-provider';
import type { TBalanceAuditReconcileConfig } from 'librechat-data-provider';
import type { AdminBalanceAuditRequester } from '@librechat/data-schemas';
import type { BalanceAuditReconcileDeps } from './balanceAudit';
import { reconcileBalanceAuditEntries } from './balanceAudit';
import { getSafeErrorMetadata } from '~/utils/errors';

const HOUR_MS = 60 * 60_000;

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

/** One scheduled run. Counts only: requester ids stay in the one-shot's own log line. */
export interface BalanceAuditRunReport {
  decidedSince: string;
  decidedUntil: string;
  requesters: number;
  verificados: number;
  reconstruidos: number;
  ignorados: number;
  /** Applied operations the outbox still owes (`auditDue`), left for the outbox to write. */
  pulados: number;
  /** Requesters whose reconcile threw; what was written stays and the next run retries. */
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
    report.pulados += auditPending;
    try {
      const result = await reconcileBalanceAuditEntries(reconcileDeps, { requestedById, windowMs });
      report.verificados += result.verificados;
      report.reconstruidos += result.reconstruidos;
      report.ignorados += result.ignorados;
    } catch (error) {
      report.erros++;
      deps.logger.error('[balanceAuditSchedule] requester reconcile failed', {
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
 * reach `appConfig`: they are applied here. A schedule croner refuses disables the job instead of
 * failing the boot.
 */
export function startBalanceAuditSchedule(
  config: Partial<TBalanceAuditReconcileConfig> | undefined,
  deps: BalanceAuditScheduleDeps,
): Cron | null {
  if (config?.enabled !== true) {
    deps.logger.info(
      '[balanceAuditSchedule] Disabled (balance.auditReconcile.enabled is not true)',
    );
    return null;
  }
  const schedule = config.schedule ?? DEFAULT_BALANCE_AUDIT_RECONCILE_SCHEDULE;
  const timezone = config.timezone ?? DEFAULT_BALANCE_AUDIT_RECONCILE_TIMEZONE;
  const windowHours = config.windowHours ?? DEFAULT_BALANCE_AUDIT_RECONCILE_WINDOW_HOURS;
  const windowMs = windowHours * HOUR_MS;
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
  deps.logger.info('[balanceAuditSchedule] Scheduled', {
    schedule,
    timezone,
    windowHours,
    nextRun: job.nextRun()?.toISOString() ?? null,
  });
  return job;
}
