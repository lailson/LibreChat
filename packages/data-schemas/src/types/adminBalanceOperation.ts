import type { Types } from 'mongoose';

/**
 * `applied`, `rejected` and `void` are final; nothing leaves them. See
 * docs/admin-balance-operation-design.md for every transition and its atomic filter.
 */
export type AdminBalanceOperationState = 'pending' | 'applied' | 'rejected' | 'void';

/**
 * Codes of a recorded rejection; all final, a new adjustment needs a new `operationId`.
 * `INSUFFICIENT_BALANCE`: a debit larger than `tokenCredits`, or than what the reservations of
 * in-flight requests leave available (`tokenCredits − reservedCredits`).
 * `BALANCE_INVALID`: `tokenCredits` is not a number, or `|tokenCredits| + |delta|` leaves the
 * safe-integer range (this includes NaN and ±Infinity); or, on a debit, `reservedCredits` is
 * present but not a safe non-negative number, or is below the sum of the reservations it should
 * hold (not trusted; the 409 names `field: 'reservedCredits'`).
 * `MARKER_LIMIT`: the balance holds the deployment's maximum of decision markers; call support.
 */
export type AdminBalanceRejectCode = 'INSUFFICIENT_BALANCE' | 'BALANCE_INVALID' | 'MARKER_LIMIT';

/** Why an operation is `void`: its outcome is unknown, never "nothing changed". */
export type AdminBalanceVoidReason = 'BALANCE_DELETED';

/** The authenticated caller: the audited actor of an operation or of a replay. */
export interface AdminBalancePrincipal {
  id: string;
  email?: string;
  name?: string;
}

/** Who the caller says it acts for (e.g. the panel operator). Informative, never compared. */
export interface AdminBalanceActor {
  id?: string;
  email: string;
  name?: string;
}

/**
 * Identical retries (same caller, same origin) aggregate into one entry: `at` is the first,
 * `lastAt` the latest, `count` how many. A different caller or origin is a new entry.
 */
export interface AdminBalanceReplay {
  requestedBy: AdminBalancePrincipal;
  onBehalfOf?: AdminBalanceActor | null;
  at: Date;
  lastAt: Date;
  count: number;
}

/**
 * Decision marker kept on the balance document (`adminOps`, `select: false`). It is written in
 * the same update that moves `tokenCredits` and is never removed, so it proves the decision and
 * locks the operation for good. `nonce` identifies the request whose write made the decision.
 */
export interface IAdminBalanceOpMarker {
  id: string;
  nonce: string;
  kind: 'applied' | 'rejected';
  code?: AdminBalanceRejectCode | null;
  delta: number;
  before: number | null;
  after: number | null;
  /** `reservedCredits` and `tokenCredits − reservedCredits` seen by the decision. */
  reserved?: number | null;
  available?: number | null;
  tx?: Types.ObjectId | null;
  at: Date;
}

export interface IAdminBalanceOperation {
  _id: string;
  user: Types.ObjectId;
  userEmail?: string;
  balanceId: Types.ObjectId;
  deltaCredits: number;
  reason: string;
  requestedBy: AdminBalancePrincipal;
  onBehalfOf?: AdminBalanceActor | null;
  /** Replays keyed by a hash of caller and origin (one entry per source). */
  replayLog?: Record<string, AdminBalanceReplay>;
  requestHash: string;
  state: AdminBalanceOperationState;
  rejectCode?: AdminBalanceRejectCode | null;
  voidReason?: AdminBalanceVoidReason | null;
  balanceBefore?: number | null;
  balanceAfter?: number | null;
  /** Reserved and available credits at the decision (copied from the marker). */
  balanceReserved?: number | null;
  balanceAvailable?: number | null;
  transactionId: Types.ObjectId;
  /** Outbox: applied, ledger row not confirmed yet. */
  ledgerDue: boolean;
  /** Outbox: the decision's audit entry not confirmed yet. */
  auditDue: boolean;
  /**
   * Sweeper scheduling, one set per queue: `*NextAt` is the earliest next attempt, `*Failures`
   * the backoff exponent (reset when that queue succeeds), `*DueSince` when the item entered the
   * queue (age alert).
   */
  pendingNextAt?: Date | null;
  pendingFailures?: number;
  pendingDueSince?: Date | null;
  pendingLastError?: string | null;
  /** Set when a pending operation failed `PENDING_ALERT_TICKS` sweeps; cleared when it settles. */
  stuckSince?: Date | null;
  ledgerNextAt?: Date | null;
  ledgerFailures?: number;
  ledgerDueSince?: Date | null;
  ledgerLastError?: string | null;
  auditNextAt?: Date | null;
  auditFailures?: number;
  auditDueSince?: Date | null;
  auditLastError?: string | null;
  createdAt: Date;
  decidedAt?: Date | null;
  finalizedAt?: Date | null;
  tenantId?: string;
}

export type AdminBalanceTarget = { userId: string } | { email: string };

export interface AdminBalanceAdjustmentInput {
  operationId: string;
  target: AdminBalanceTarget;
  deltaCredits: number;
  reason: string;
  requestedBy: AdminBalancePrincipal;
  onBehalfOf?: AdminBalanceActor;
}

/** A gate refusal of a NEW operation: nothing is written, the same id can be retried later. */
export type AdminBalanceGateCode = 'BALANCE_DISABLED' | 'DELTA_ABOVE_CEILING';

/**
 * Deployment state consulted only before a NEW operation is inserted. Inserting is the
 * commitment: from then on only the balance document decides, so an existing operation never
 * passes through the gate again.
 */
export interface AdminBalanceAdjustmentGate {
  resolveUser: (target: AdminBalanceTarget) => Promise<{ id: string; email?: string } | null>;
  checkFirstDecision: () => Promise<AdminBalanceGateCode | null>;
}

export interface AdminBalanceReceipt {
  operationId: string;
  state: AdminBalanceOperationState;
  /** The tenant the operation ran (and audited) in — reconciliation chains by it. */
  tenantId?: string | null;
  user: { id: string; email: string | null };
  deltaCredits: number;
  reason: string;
  requestedBy: AdminBalancePrincipal;
  onBehalfOf: AdminBalanceActor | null;
  replays: {
    requestedBy: AdminBalancePrincipal;
    onBehalfOf: AdminBalanceActor | null;
    at: string;
    lastAt: string;
    count: number;
  }[];
  balanceBefore: number | null;
  balanceAfter: number | null;
  /** Credits held by in-flight requests at the decision, and `balanceBefore` minus them. */
  balanceReserved: number | null;
  balanceAvailable: number | null;
  /** Only on an applied operation. */
  transactionId: string | null;
  /** On an applied operation, `false` means the ledger row is still being written (still a final receipt). */
  ledgerRecorded: boolean;
  rejectCode: AdminBalanceRejectCode | null;
  voidReason: AdminBalanceVoidReason | null;
  createdAt: string;
  decidedAt: string | null;
}

/**
 * Answers that decide nothing about the operation.
 * `SERVICE_UNAVAILABLE`: this request recorded nothing (a dependency failed before its write);
 * repeat it with the SAME operationId, since an earlier request may have recorded it.
 * `INVALID_REQUEST`: the operation failed schema validation before reaching the server (`field`).
 * Gate codes, `USER_NOT_FOUND`, `BALANCE_NOT_INITIALIZED` and `MULTIPLE_BALANCES`: a new
 * operation was refused before insertion; nothing is written and the same id can be retried.
 * `OPERATION_CONFLICT`: the id exists with a different user, delta or reason.
 * `OUTCOME_UNKNOWN`: the operation is persisted and still `pending`; repeat the same request
 * (the sweeper converges it meanwhile).
 */
export type AdminBalanceAdjustmentErrorCode =
  | AdminBalanceGateCode
  | 'USER_NOT_FOUND'
  | 'OPERATION_CONFLICT'
  | 'BALANCE_NOT_INITIALIZED'
  | 'MULTIPLE_BALANCES'
  | 'SERVICE_UNAVAILABLE'
  | 'INVALID_REQUEST'
  | 'OUTCOME_UNKNOWN';

export type AdminBalanceAdjustmentResult =
  | { ok: true; receipt: AdminBalanceReceipt; replayed: boolean }
  | { ok: false; code: AdminBalanceAdjustmentErrorCode; field?: string };

export interface AdminBalanceSweepQueueReport {
  processed: number;
  failed: number;
  /** Age in ms of the oldest item still in the queue after the tick, or null when empty. */
  oldestAgeMs: number | null;
  /** The queue itself failed this tick (logged); the other queues still ran. */
  error?: boolean;
}

/** Fork: who requested applied operations in a window, for the scheduled audit reconcile. */
export interface AdminBalanceAuditRequester {
  requestedById: string;
  /** Applied operations still owed by the outbox (`auditDue`); the reconcile leaves them alone. */
  auditPending: number;
}

export interface AdminBalanceSweepReport {
  pending: AdminBalanceSweepQueueReport;
  ledger: AdminBalanceSweepQueueReport;
  audit: AdminBalanceSweepQueueReport;
}
