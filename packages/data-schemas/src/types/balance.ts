import type {
  TWeeklyBalanceConfig,
  TWeeklyLimit,
  RefillIntervalUnit,
  WeeklyBar,
} from 'librechat-data-provider';
import type { Document, Types } from 'mongoose';
import type { IAdminBalanceOpMarker } from './adminBalanceOperation';

export type { WeeklyBar } from 'librechat-data-provider';

export interface WeeklyReset {
  applied?: boolean;
  ledgerRecorded?: boolean;
  operationId?: string;
  transactionId?: Types.ObjectId;
  at: Date;
  actor: string;
  reason: string;
  bar: WeeklyBar | 'both';
  windowStart: Date;
}

export interface WeeklyUsage {
  windowStart: Date;
  used: TWeeklyLimit;
  reserved: TWeeklyLimit;
  resets: WeeklyReset[];
}

/** Whole credits held against a balance while the request that reserved them is in flight */
export interface IBalanceReservation {
  id: string;
  /** Extra credits only; the weekly bucket has its own amount below. */
  amount: number;
  expiresAt: Date;
  /** Weekly usage is separate from the legacy extra-credit hold in amount. */
  weekly?: { bar: WeeklyBar; windowStart: Date; amount: number };
}

/** An applied auto-refill whose ledger transaction has not been confirmed as recorded */
export interface IBalancePendingRefill {
  transactionId: Types.ObjectId;
  rawAmount: number;
}

export interface IBalance extends Document {
  user: Types.ObjectId;
  tokenCredits: number;
  // Automatic refill settings
  autoRefillEnabled: boolean;
  refillIntervalValue: number;
  refillIntervalUnit: RefillIntervalUnit;
  lastRefill: Date;
  refillAmount: number;
  tenantId?: string;
  /** Reservation state is excluded from reads unless explicitly selected */
  reservations?: IBalanceReservation[];
  /** Sum of `reservations` amounts, maintained by the same writes */
  reservedCredits?: number;
  pendingRefill?: IBalancePendingRefill;
  adminOps?: IAdminBalanceOpMarker[];
  weekly?: WeeklyUsage;
  pendingWeeklyResets?: WeeklyReset[];
  weeklyLimit?: TWeeklyLimit;
}

/** Plain data fields for creating or updating a balance record (no Mongoose Document methods) */
export interface IBalanceUpdate {
  user?: string;
  weeklyLimit?: TWeeklyLimit;
  tokenCredits?: number;
  autoRefillEnabled?: boolean;
  refillIntervalValue?: number;
  refillIntervalUnit?: RefillIntervalUnit;
  refillAmount?: number;
  lastRefill?: Date;
}

/** Holds credits against a user's balance for the lifetime of one in-flight request */
export interface BalanceReservationRequest {
  weekly?: TWeeklyBalanceConfig;
  model?: string;
  user: string;
  /** Unique per request; the release addresses the reservation by this id */
  reservationId: string;
  /** Credits the request is admitted against */
  amount: number;
  /** An unreleased reservation stops counting against the balance at this instant */
  expiresAt: Date;
  /** Creates the balance record with these fields when the user has none */
  initialBalance?: IBalanceUpdate;
}

export interface BalanceReservationRenewal {
  user: string;
  reservationId: string;
  expiresAt: Date;
}

export interface BalanceReservationRelease {
  bar?: WeeklyBar;
  user: string;
  reservationId: string;
  /** The amount that was reserved */
  amount: number;
}

export interface BalanceReservationResult {
  bar?: WeeklyBar;
  windowStart?: Date;
  reserved: boolean;
  /** Credits not held by other in-flight requests, after any auto-refill */
  balance: number;
}

export interface WeeklyCharge {
  windowStart?: Date;
  policy: TWeeklyBalanceConfig;
  model?: string;
  reservationId?: string;
}

export interface WeeklyDebit {
  amount: number;
  weekly: WeeklyCharge;
}

export interface WeeklyResetRequest {
  user: string;
  bar: WeeklyBar | 'both';
  reason: string;
  actor: string;
  operationId: string;
}

export type WeeklyResetResult =
  | { ok: true }
  | {
      ok: false;
      error: {
        code:
          | 'weekly_disabled'
          | 'weekly_window_changed'
          | 'weekly_reset_limit'
          | 'USER_NOT_FOUND'
          | 'OPERATION_CONFLICT';
      };
    };
