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
  /** Applied resets of `windowStart` counting this one, frozen so a replay answers the same. */
  resetsThisWeek?: number;
  at: Date;
  actor: string;
  reason: string;
  bar: WeeklyBar | 'both';
  windowStart: Date;
}

export interface WeeklyUsage {
  /** Start of the week (`reset`); also the window of every bar that is not daily. */
  windowStart: Date;
  used: TWeeklyLimit;
  reserved: TWeeklyLimit;
  resets: WeeklyReset[];
  /** Fork: start of the current day of each daily bar; absent for weekly bars. */
  barStarts?: Partial<Record<WeeklyBar, Date>>;
}

/** Whole credits held against a balance while the request that reserved them is in flight */
export interface IBalanceReservation {
  id: string;
  /** Extra credits only; the weekly bucket has its own amount below. */
  amount: number;
  expiresAt: Date;
  /** Weekly usage is separate from the legacy extra-credit hold in amount. */
  weekly?: { bar: WeeklyBar; windowStart: Date; amount: number };
  /** Fork: the hold on the monthly allowance window the request was admitted in. */
  allowance?: { windowStart: Date; amount: number };
}

/** Fork: credits of one monthly allowance window, settled and held by in-flight requests. */
export interface AllowanceUsage {
  windowStart: Date;
  used: number;
  reserved: number;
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
  /** Fork: one entry per open allowance window; absent until the first allowance request. */
  allowance?: AllowanceUsage[];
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
  /**
   * The turn's hold on each weekly bar, when it admitted more than one (a turn whose connected
   * agents use another bar). A debit settles against the hold of its own bar, so the credits
   * held for that bar are the ones spent; `reservationId` is the fallback.
   */
  barReservations?: Partial<Record<WeeklyBar, string>>;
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
  /** Scoped to `user`: one batch may reuse the same id across many users. */
  operationId: string;
  /** The window the operator saw; a reset of a window that has since turned is refused. */
  expectedWindowStart?: Date;
}

/** What a reset did, rebuilt identically from its marker or its ledger row on every replay. */
export interface WeeklyResetReceipt {
  operationId: string;
  userId: string;
  bar: WeeklyBar | 'both';
  /** False when the bar was already empty: recorded, but no allowance consumed. */
  applied: boolean;
  actor: string;
  reason: string;
  windowStart: Date;
  resetAt: Date;
  resetsThisWeek: number;
}

export type WeeklyResetErrorCode =
  | 'WEEKLY_DISABLED'
  | 'USER_NOT_FOUND'
  | 'OPERATION_CONFLICT'
  | 'RESET_LIMIT_REACHED'
  | 'WINDOW_MISMATCH'
  | 'INVALID_BAR';

export type WeeklyResetResult =
  | { ok: true; value: WeeklyResetReceipt; replayed: boolean }
  | { ok: false; error: { code: WeeklyResetErrorCode } };
