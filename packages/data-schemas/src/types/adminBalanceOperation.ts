import type { Types } from 'mongoose';

export type AdminBalanceOperationState = 'pending' | 'applied' | 'rejected';

/**
 * Codes of a recorded rejection. All are FINAL: the operation never applies, and a new
 * adjustment needs a new `operationId`.
 * `INSUFFICIENT_BALANCE`: a debit larger than `tokenCredits`.
 * `BALANCE_INVALID`: `tokenCredits` is not a number.
 * `BALANCE_REPLACED`: the targeted balance document is gone and the user has another one.
 * `BALANCE_REMOVED`: the targeted balance document is gone and the user has none.
 */
export type AdminBalanceRejectCode =
  | 'INSUFFICIENT_BALANCE'
  | 'BALANCE_INVALID'
  | 'BALANCE_REPLACED'
  | 'BALANCE_REMOVED';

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

export interface AdminBalanceReplay {
  requestedBy: AdminBalancePrincipal;
  onBehalfOf?: AdminBalanceActor | null;
  at: Date;
}

/**
 * Decision marker kept on the balance document (`adminOps`, `select: false`). It is written in
 * the same update that moves `tokenCredits`, so it is the source of truth for whether an
 * operation was applied; the operation document only copies it afterwards. `nonce` identifies
 * the request attempt whose write made the decision.
 */
export interface IAdminBalanceOpMarker {
  id: string;
  nonce: string;
  kind: 'applied' | 'rejected';
  code?: AdminBalanceRejectCode | null;
  delta: number;
  before: number | null;
  after: number | null;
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
  replays?: AdminBalanceReplay[];
  requestHash: string;
  state: AdminBalanceOperationState;
  rejectCode?: AdminBalanceRejectCode | null;
  balanceBefore?: number | null;
  balanceAfter?: number | null;
  transactionId: Types.ObjectId;
  ledgerRecorded: boolean;
  settleAttempts?: number;
  lastLedgerFailureAt?: Date | null;
  createdAt: Date;
  decidedAt?: Date | null;
  tenantId?: string;
}

export interface AdminBalanceAdjustmentInput {
  operationId: string;
  userId: string;
  userEmail?: string;
  deltaCredits: number;
  reason: string;
  requestedBy: AdminBalancePrincipal;
  onBehalfOf?: AdminBalanceActor;
}

export interface AdminBalanceReceipt {
  operationId: string;
  state: AdminBalanceOperationState;
  user: { id: string; email: string | null };
  deltaCredits: number;
  reason: string;
  requestedBy: AdminBalancePrincipal;
  onBehalfOf: AdminBalanceActor | null;
  replays: {
    requestedBy: AdminBalancePrincipal;
    onBehalfOf: AdminBalanceActor | null;
    at: string;
  }[];
  balanceBefore: number | null;
  balanceAfter: number | null;
  /** Only on an applied operation. */
  transactionId: string | null;
  /** `false` on an applied operation means the ledger row is not confirmed: reconcile by hand. */
  ledgerRecorded: boolean;
  rejectCode: AdminBalanceRejectCode | null;
  createdAt: string;
  decidedAt: string | null;
}

/**
 * Answers where nothing about the operation was decided. All but `OUTCOME_UNKNOWN` are
 * reversible pre-checks: no operation is written, and the same `operationId` may be retried
 * once the cause is fixed.
 * `OPERATION_CONFLICT`: the id exists with a different user, delta or reason.
 * `BALANCE_NOT_INITIALIZED`: the user has no balance document.
 * `MULTIPLE_BALANCES`: the user has more than one balance document.
 * `OUTCOME_UNKNOWN`: the operation stays `pending`; repeating the same POST converges it.
 */
export type AdminBalanceAdjustmentErrorCode =
  | 'OPERATION_CONFLICT'
  | 'BALANCE_NOT_INITIALIZED'
  | 'MULTIPLE_BALANCES'
  | 'OUTCOME_UNKNOWN';

export type AdminBalanceAdjustmentResult =
  | { ok: true; receipt: AdminBalanceReceipt; replayed: boolean }
  | { ok: false; code: AdminBalanceAdjustmentErrorCode };
