import type { Types } from 'mongoose';

export type AdminBalanceOperationState = 'pending' | 'applied' | 'rejected';

/**
 * `INSUFFICIENT_BALANCE`: a debit larger than `tokenCredits − reservedCredits`.
 * `BALANCE_NOT_INITIALIZED`: the balance document exists but `tokenCredits` is not a number.
 */
export type AdminBalanceRejectCode = 'INSUFFICIENT_BALANCE' | 'BALANCE_NOT_INITIALIZED';

export interface AdminBalanceActor {
  id?: string;
  email: string;
  name?: string;
}

/**
 * Decision marker kept on the balance document (`adminOps`, `select: false`). It is written in
 * the same update that moves `tokenCredits`, so it is the source of truth for whether an
 * operation was applied; the operation document only copies it afterwards.
 */
export interface IAdminBalanceOpMarker {
  id: string;
  kind: 'applied' | 'rejected';
  code?: AdminBalanceRejectCode | null;
  delta: number;
  before: number | null;
  after: number | null;
  available: number | null;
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
  actor: AdminBalanceActor;
  requestedBy?: string;
  requestHash: string;
  state: AdminBalanceOperationState;
  rejectCode?: AdminBalanceRejectCode | null;
  balanceBefore?: number | null;
  balanceAfter?: number | null;
  available?: number | null;
  transactionId: Types.ObjectId;
  ledgerRecorded: boolean;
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
  actor: AdminBalanceActor;
  requestedBy?: string;
}

export interface AdminBalanceReceipt {
  operationId: string;
  state: AdminBalanceOperationState;
  user: { id: string; email: string | null };
  deltaCredits: number;
  reason: string;
  actor: AdminBalanceActor;
  balanceBefore: number | null;
  balanceAfter: number | null;
  available: number | null;
  transactionId: string;
  ledgerRecorded: boolean;
  rejectCode: AdminBalanceRejectCode | null;
  createdAt: string;
  decidedAt: string | null;
}

/**
 * `OPERATION_CONFLICT`: the id exists with a different user, delta or reason.
 * `BALANCE_NOT_INITIALIZED`: the user has no balance document; nothing was written.
 * `OUTCOME_UNKNOWN`: the operation stays `pending`; a repeated POST or a GET converges it.
 * `PENDING_OPERATIONS_UNRESOLVED`: an older pending operation of the same user could not be
 * finalized, and deciding a new one could evict its marker from the capped `adminOps`.
 */
export type AdminBalanceAdjustmentErrorCode =
  | 'OPERATION_CONFLICT'
  | 'BALANCE_NOT_INITIALIZED'
  | 'OUTCOME_UNKNOWN'
  | 'PENDING_OPERATIONS_UNRESOLVED';

export type AdminBalanceAdjustmentResult =
  | { ok: true; receipt: AdminBalanceReceipt; replayed: boolean }
  | { ok: false; code: AdminBalanceAdjustmentErrorCode };
