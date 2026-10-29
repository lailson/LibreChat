import { logger, adminBalanceAuditKey } from '@librechat/data-schemas';
import type {
  RecordAuditEntryOptions,
  RecordAuditEntryInput,
  AdminAuditLogEntry,
  AdminBalanceReceipt,
  AuditAction,
  IAuditLog,
} from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { getSafeErrorMetadata } from '~/utils/errors';

/** How far back one reconciliation looks by default. */
export const RECONCILE_WINDOW_MS: number = 48 * 60 * 60_000;
const RECONCILE_PAGE = 500;
const ACTION: AuditAction = 'balance.adjusted';

export interface BalanceAuditReconcileDeps {
  listAppliedAdminBalanceAdjustments: (query: {
    requestedById: string;
    decidedSince: Date;
    decidedUntil?: Date;
    limit: number;
    afterDecidedAt?: Date;
    afterOperationId?: string;
  }) => Promise<AdminBalanceReceipt[]>;
  findAuditEntryByKey: (
    tenantId: string | undefined,
    action: AuditAction,
    idempotencyKey: string,
  ) => Promise<AdminAuditLogEntry | null>;
  recordAuditEntry: (
    input: RecordAuditEntryInput,
    options?: RecordAuditEntryOptions,
  ) => Promise<IAuditLog | null>;
  /** Injectable clock for deterministic tests; defaults to the system clock. */
  clock?: () => Date;
}

export interface BalanceAuditReconcileResult {
  /** Applied operations whose audit entry was already there. */
  verificados: number;
  /** Applied operations whose missing audit entry was written now. */
  reconstruidos: number;
  /** Ledger rows without an `operationId`, which cannot be matched to an entry. */
  ignorados: number;
  /** Operations whose audit lookup or append failed; retried on a later run. */
  erros: number;
}

function reconstructedEntry(op: AdminBalanceReceipt, tenantId?: string): RecordAuditEntryInput {
  const { requestedBy } = op;
  return {
    action: ACTION,
    outcome: 'success',
    severity: 'warning',
    /* Opaque identification: the immutable audit log carries no personal data
       (same rule as the file-deletion audit) — the stable id doubles as name. */
    actor: { type: 'user', id: requestedBy.id, name: requestedBy.id },
    target: { type: 'user', id: op.user.id },
    metadata: {
      reconstruida: true,
      operationId: op.operationId,
      state: op.state,
      deltaCredits: op.deltaCredits,
      balanceBefore: op.balanceBefore,
      balanceAfter: op.balanceAfter,
      balanceReserved: op.balanceReserved,
      balanceAvailable: op.balanceAvailable,
      transactionId: op.transactionId,
      onBehalfOf: op.onBehalfOf?.id ?? null,
      reason: op.reason,
      decidedAt: op.decidedAt,
    },
    /** The key the original write uses: a late original and a reconstruction dedupe each other. */
    idempotencyKey: adminBalanceAuditKey(op.operationId),
    tenantId,
  };
}

/**
 * One-shot: for each applied operation the caller decided in the window, writes the
 * `balance.adjusted` audit entry when the chain has none for its `operationId`. Idempotent by
 * construction — the lookup is the guard and the append is keyed the same way. Failed operations
 * are counted and skipped for this pass; a rerun retries them without starving later operations.
 */
export async function reconcileBalanceAuditEntries(
  deps: BalanceAuditReconcileDeps,
  scope: { requestedById: string; tenantId?: string; windowMs?: number },
): Promise<BalanceAuditReconcileResult> {
  const now = (deps.clock ?? (() => new Date()))();
  const result: BalanceAuditReconcileResult = {
    verificados: 0,
    reconstruidos: 0,
    ignorados: 0,
    erros: 0,
  };
  const decidedSince = new Date(now.getTime() - (scope.windowMs ?? RECONCILE_WINDOW_MS));
  let afterDecidedAt: Date | undefined;
  let afterOperationId: string | undefined;

  for (;;) {
    const page = await deps.listAppliedAdminBalanceAdjustments({
      requestedById: scope.requestedById,
      decidedSince,
      decidedUntil: now,
      limit: RECONCILE_PAGE,
      afterDecidedAt,
      afterOperationId,
    });
    if (page.length === 0) {
      break;
    }
    for (const op of page) {
      if (!op.operationId) {
        result.ignorados++;
        continue;
      }
      const key = adminBalanceAuditKey(op.operationId);
      /* The chain belongs to the OPERATION's tenant: the original write ran there. */
      const opTenantId = op.tenantId ?? scope.tenantId;
      let stage: 'lookup' | 'append' | 'not_persisted' = 'lookup';
      try {
        if (await deps.findAuditEntryByKey(opTenantId, ACTION, key)) {
          result.verificados++;
          continue;
        }
        stage = 'append';
        const entry = await deps.recordAuditEntry(reconstructedEntry(op, opTenantId), {
          failClosed: true,
        });
        if (!entry) {
          stage = 'not_persisted';
          throw new Error('Audit entry was not persisted');
        }
        result.reconstruidos++;
      } catch (error) {
        result.erros++;
        logger.error('[balanceAudit] operation reconcile failed', {
          stage,
          operationId: op.operationId,
          requestedById: scope.requestedById,
          error: getSafeErrorMetadata(error),
        });
      }
    }
    const last = page[page.length - 1];
    /** The keyset cursor always advances past the last row, ties included. */
    if (page.length < RECONCILE_PAGE || !last?.decidedAt) {
      break;
    }
    afterDecidedAt = new Date(last.decidedAt);
    afterOperationId = last.operationId;
  }

  logger.info('[balanceAudit] reconcile done', { requestedById: scope.requestedById, ...result });
  return result;
}

/** `POST /api/admin/balance-audit/reconcile`: reconciles the caller's own operations. */
export function createBalanceAuditHandlers(deps: BalanceAuditReconcileDeps): {
  reconcile: (req: ServerRequest, res: Response) => Promise<Response>;
} {
  async function reconcile(req: ServerRequest, res: Response) {
    const id = req.user?._id?.toString() ?? req.user?.id;
    if (!id) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    try {
      const result = await reconcileBalanceAuditEntries(deps, {
        requestedById: id,
        tenantId: req.user?.tenantId,
      });
      return res.status(200).json(result);
    } catch (error) {
      logger.error('[balanceAudit] reconcile error:', { error: getSafeErrorMetadata(error) });
      return res.status(500).json({ error: 'Failed to reconcile the audit trail' });
    }
  }

  return { reconcile };
}
