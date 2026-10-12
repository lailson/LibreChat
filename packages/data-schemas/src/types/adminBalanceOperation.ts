import type { Types } from 'mongoose';

export type AdminBalanceOperationState = 'pending' | 'applied' | 'rejected';

/**
 * `INSUFFICIENT_BALANCE`: a debit larger than `tokenCredits`.
 * `BALANCE_NOT_INITIALIZED`: `tokenCredits` is not a number, or the balance document the
 * operation targeted no longer exists.
 */
export type AdminBalanceRejectCode = 'INSUFFICIENT_BALANCE' | 'BALANCE_NOT_INITIALIZED';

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
  transactionId: string;
  /** `false` on an applied operation means the ledger row is not confirmed: reconcile by hand. */
  ledgerRecorded: boolean;
  rejectCode: AdminBalanceRejectCode | null;
  createdAt: string;
  decidedAt: string | null;
}

/**
 * `OPERATION_CONFLICT`: the id exists with a different user, delta or reason.
 * `BALANCE_NOT_INITIALIZED`: the user has no balance document; nothing was written.
 * `MULTIPLE_BALANCES`: the user has more than one balance document; nothing was written.
 * `OUTCOME_UNKNOWN`: the operation stays `pending`; repeating the same POST converges it.
 * `PENDING_OPERATIONS_UNRESOLVED`: an earlier decided operation of the same user
 * (`blockingOperationId`) could not be finalized yet, and deciding a new one could evict its
 * marker from the capped `adminOps`.
 */
export type AdminBalanceAdjustmentErrorCode =
  | 'OPERATION_CONFLICT'
  | 'BALANCE_NOT_INITIALIZED'
  | 'MULTIPLE_BALANCES'
  | 'OUTCOME_UNKNOWN'
  | 'PENDING_OPERATIONS_UNRESOLVED';

export type AdminBalanceAdjustmentResult =
  | { ok: true; receipt: AdminBalanceReceipt; replayed: boolean }
  | {
      ok: false;
      code: AdminBalanceAdjustmentErrorCode;
      blockingOperationId?: string;
      settleAttempts?: number;
    };
