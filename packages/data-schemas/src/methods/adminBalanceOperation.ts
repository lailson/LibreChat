import { createHash, randomUUID } from 'node:crypto';
import type { FilterQuery, Model, Query, Types, UpdateQuery } from 'mongoose';
import type {
  AdminBalanceAdjustmentResult,
  AdminBalanceAdjustmentInput,
  AdminBalanceAdjustmentGate,
  AdminBalanceAuditRequester,
  AdminBalanceReplay,
  AdminBalanceSweepQueueReport,
  AdminBalanceRejectCode,
  RecordAuditEntryOptions,
  AdminBalanceSweepReport,
  RecordAuditEntryInput,
  IAdminBalanceOperation,
  IAdminBalanceOpMarker,
  AdminBalanceReceipt,
  AdminBalanceTarget,
  IAuditLog,
  IBalanceReservation,
  IBalance,
} from '~/types';
import type { ITransaction } from '~/schema/transaction';
import type { Held } from './reservations';
import { ADMIN_OP_REPLAY_LIMIT } from '~/schema/adminBalanceOperation';
import { runAsSystem, tenantStorage } from '~/config/tenantContext';
import { buildIndexWithRetry } from '~/utils/retry';
import { removeReservations } from './reservations';
import logger from '~/config/winston';

/**
 * Design and invariants (I1–I7): docs/admin-balance-operation-design.md. Everything here uses
 * single-document atomic writes: production Mongo is standalone, without transactions.
 */

/** Read → decide rounds before answering OUTCOME_UNKNOWN; the sweeper continues from there. */
export const MAX_DECISION_ROUNDS = 3;
/** Waits between the T2 attempts made when a marker exists (3 attempts, 2 waits). */
export const FINALIZE_RETRY_DELAYS_MS: readonly number[] = [50, 200];
/** Base wait, jittered up to twice, before a decision round that follows a missed write. */
const DECISION_RETRY_MS = 20;
/**
 * Wait on a peer's index build at most this long; past it the sweeper logs and runs its queues
 * without `hint`.
 */
const INDEX_BUILD_DEADLINE_MS = 60_000;
/**
 * After a failed index build the sweeper does not wait again on every tick: its queues run
 * without `hint` and the build is tried again once this long has passed.
 */
export const INDEX_RETRY_AFTER_MS: number = 10 * 60_000;
/** `<queue>LastError` keeps at most this many characters. */
const LAST_ERROR_MAX = 200;

/**
 * Decision markers a balance may hold (I6). A code constant, never configuration: two processes
 * with different caps would disagree on the last slot (one rejects with MARKER_LIMIT while the
 * other applies). It changes only by release, and only upward.
 */
export const MARKER_CAP = 1000;

/**
 * Failed sweeps of a pending operation before it is reported as stuck: an error log and
 * `stuckSince`. It is never closed without a decision by the domain; it keeps being retried.
 */
export const PENDING_ALERT_TICKS = 20;

/** A pending operation becomes the sweeper's after this long, so it does not race a live POST. */
export const SWEEP_GRACE_MS = 30_000;
const SWEEP_BACKOFF_BASE_MS = 30_000;
const SWEEP_BACKOFF_MAX_MS = 15 * 60_000;
/** Items per queue per tick, across all tenants of this database. */
export const SWEEP_BATCH = 50;

/** A void operation's outcome is unknown, never "denied". */
const AUDIT_OUTCOME = {
  pending: 'pending',
  applied: 'success',
  rejected: 'denied',
  void: 'unknown',
} as const;

/** Context of the ledger rows this route writes; `add-balance` keeps `admin`. */
export const ADMIN_ADJUSTMENT_CONTEXT = 'admin-adjustment';

/** Idempotency key of an operation's `balance.adjusted` audit entry: one entry per decision. */
export function adminBalanceAuditKey(operationId: string): string {
  return `${operationId}:decided`;
}

type Decision = 'applied' | 'rejected';

interface ConvergeOptions {
  /** This call's nonce: a marker carrying it was written by this call. */
  nonce: string;
  /** Retry T2 with short waits (client calls); the sweeper tries it once per item. */
  retryT2: boolean;
  /** The last real error met, for `pendingLastError`. */
  diag: { error?: unknown };
}

export interface AdminBalanceOperationDeps {
  recordAuditEntry?: (
    input: RecordAuditEntryInput,
    options?: RecordAuditEntryOptions,
  ) => Promise<IAuditLog | null>;
  /** Injectable clock for deterministic tests; defaults to the system clock. */
  clock?: () => Date;
  /** Injectable wait between T2 attempts; defaults to a timer. */
  sleep?: (ms: number) => Promise<void>;
  /** How long the sweeper waits on another process's index build before going unhinted. */
  indexBuildDeadlineMs?: number;
  indexBuildPollMs?: number;
}

export interface AdminBalanceOperationMethods {
  applyAdminBalanceAdjustment: (
    input: AdminBalanceAdjustmentInput,
    gate: AdminBalanceAdjustmentGate,
  ) => Promise<AdminBalanceAdjustmentResult>;
  /** Pure read: never finalizes. */
  getAdminBalanceAdjustment: (operationId: string) => Promise<AdminBalanceReceipt | null>;
  /**
   * Applied operations one caller requested, decided at or after `decidedSince`, oldest first.
   * Pure read, in the caller's tenant; a caller reconciling its own audit trail pages by moving
   * `decidedSince` to the last `decidedAt` it read (inclusive, so it dedupes by `operationId`).
   */
  listAppliedAdminBalanceAdjustments: (query: {
    requestedById: string;
    decidedSince: Date;
    decidedUntil?: Date;
    limit: number;
    afterDecidedAt?: Date;
    afterOperationId?: string;
  }) => Promise<AdminBalanceReceipt[]>;
  /**
   * Fork: everyone who requested an applied operation decided in `[decidedSince, decidedUntil]`,
   * with how many of theirs the outbox still owes an audit entry. Pure read, in the caller's
   * tenant. The scheduled reconcile runs it as system, so it spans every tenant of the database,
   * like the sweeper; the one-shot then writes each entry in its operation's own tenant.
   */
  listAdminBalanceAuditRequesters: (query: {
    decidedSince: Date;
    decidedUntil: Date;
  }) => Promise<AdminBalanceAuditRequester[]>;
  /**
   * Manual closing of a stuck operation (the operator script): looks the operation up as system,
   * then plans, and with `apply` writes, inside the operation's tenant.
   */
  closeStuckAdminBalanceOperation: (input: {
    operationId: string;
    operator: string;
    apply: boolean;
  }) => Promise<
    | { action: 'not-found' }
    | { action: 'already-final'; state: IAdminBalanceOperation['state'] }
    | {
        action: 'planned';
        /** The operation as read, for `pendingLastError` and the failure counts. */
        operation: IAdminBalanceOperation;
        plan: ReturnType<typeof planManualDecision>;
        written: boolean | null;
      }
  >;
  /** One sweeper tick; run it in system context. */
  sweepAdminBalanceOperations: (options?: {
    now?: Date;
    batch?: number;
  }) => Promise<AdminBalanceSweepReport>;
}

/** Who asked is recorded, not compared: a retry from another caller is still the same request. */
export function adminBalanceRequestHash({
  userId,
  deltaCredits,
  reason,
}: {
  userId: string;
  deltaCredits: number;
  reason: string;
}): string {
  return createHash('sha256')
    .update(JSON.stringify({ userId: userId.toLowerCase(), deltaCredits, reason }))
    .digest('hex');
}

/**
 * Mongoose validates and casts before sending anything, so a ValidationError or CastError means
 * the insert never reached the server. Returns the first invalid path, or null otherwise.
 */
function clientSideRejection(err: unknown): string | null {
  if (typeof err !== 'object' || err === null) {
    return null;
  }
  const { name, path, errors } = err as {
    name?: string;
    path?: string;
    errors?: Record<string, unknown>;
  };
  if (name === 'CastError') {
    return path ?? 'unknown';
  }
  if (name === 'ValidationError') {
    return Object.keys(errors ?? {})[0] ?? 'unknown';
  }
  return null;
}

/** The operation fields a marker decides (T2), shared by finalization and marker receipts. */
export function markerFields(marker: IAdminBalanceOpMarker): Partial<IAdminBalanceOperation> {
  return {
    state: marker.kind,
    rejectCode: marker.code ?? null,
    balanceBefore: finiteOrNull(marker.before),
    balanceAfter: finiteOrNull(marker.after),
    balanceReserved: finiteOrNull(marker.reserved),
    balanceAvailable: finiteOrNull(marker.available),
    decidedAt: marker.at,
    ledgerDue: marker.kind === 'applied',
  };
}

/**
 * The operation as its marker decides it, for a receipt when T2 could not be written: the
 * decision is final on the balance, so it is answered (`ledgerRecorded: false`) while the
 * operation stays `pending` in the database for the sweeper.
 */
export function operationFromMarker(
  op: IAdminBalanceOperation,
  marker: IAdminBalanceOpMarker,
): IAdminBalanceOperation {
  return { ...op, ...markerFields(marker) } as IAdminBalanceOperation;
}

/** Code and message only, truncated; a duplicate-key error never carries its key values. */
export function describeError(error: unknown): string {
  const { code, message } = (error ?? {}) as { code?: number | string; message?: string };
  const raw = message ?? String(error);
  const text =
    code === 11000 || /E11000|dup key/i.test(raw)
      ? 'duplicate key error'
      : raw.replace(/\s+/g, ' ');
  return `${code != null ? `${code} ` : ''}${text}`.slice(0, LAST_ERROR_MAX);
}

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;
}

/** A balance outside the safe domain is recorded as unknown (`null`): Mongoose cannot store NaN. */
function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Replay entries, oldest activity first. */
function replaysByLastAt(op: IAdminBalanceOperation): [string, AdminBalanceReplay][] {
  return Object.entries(op.replayLog ?? {}).sort(
    ([, a], [, b]) => new Date(a.lastAt).getTime() - new Date(b.lastAt).getTime(),
  );
}

/** One key per source (caller + origin), safe as a document field name. */
function replayKey(input: AdminBalanceAdjustmentInput): string {
  return createHash('sha256')
    .update(JSON.stringify([input.requestedBy.id, input.onBehalfOf?.email ?? null]))
    .digest('hex')
    .slice(0, 32);
}

function toReceipt(op: IAdminBalanceOperation): AdminBalanceReceipt {
  return {
    operationId: op._id,
    state: op.state,
    tenantId: op.tenantId ?? null,
    user: { id: op.user.toString(), email: op.userEmail ?? null },
    deltaCredits: op.deltaCredits,
    reason: op.reason,
    requestedBy: op.requestedBy,
    onBehalfOf: op.onBehalfOf ?? null,
    replays: replaysByLastAt(op).map(([, replay]) => ({
      requestedBy: replay.requestedBy,
      onBehalfOf: replay.onBehalfOf ?? null,
      at: new Date(replay.at).toISOString(),
      lastAt: new Date(replay.lastAt ?? replay.at).toISOString(),
      count: replay.count ?? 1,
    })),
    balanceBefore: op.balanceBefore ?? null,
    balanceAfter: op.balanceAfter ?? null,
    balanceReserved: op.balanceReserved ?? null,
    balanceAvailable: op.balanceAvailable ?? null,
    transactionId: op.state === 'applied' ? op.transactionId.toString() : null,
    ledgerRecorded: op.state === 'applied' && !op.ledgerDue,
    rejectCode: op.rejectCode ?? null,
    voidReason: op.voidReason ?? null,
    createdAt: new Date(op.createdAt).toISOString(),
    decidedAt: op.decidedAt ? new Date(op.decidedAt).toISOString() : null,
  };
}

/**
 * The safe domain of `tokenCredits` for a delta: `|tokenCredits| + |delta|` stays within
 * `Number.MAX_SAFE_INTEGER`. It also excludes NaN and ±Infinity.
 */
function domainBound(delta: number): number {
  return Number.MAX_SAFE_INTEGER - Math.abs(delta);
}

/** What an observed `tokenCredits` decides for a delta (design §a, T1a/T1b). */
export function decisionFor(
  observed: unknown,
  delta: number,
  reserved?: unknown,
  live: readonly Held[] = [],
): {
  kind: Decision;
  code: AdminBalanceRejectCode | null;
  inDomain: boolean;
  /**
   * Which field put the state out of the domain: the balance, the reservations of a debit, or
   * (`drift`) a `reservedCredits` below the live reservations it should sum.
   */
  invalid: 'credits' | 'reserved' | 'drift' | null;
  reserved: number | null;
  available: number | null;
} {
  const bound = domainBound(delta);
  const creditsOk = inSafeDomain(observed, bound);
  const held = reservedAmount(reserved);
  const reservedOk = held != null;
  const recorded = {
    reserved: held,
    available: creditsOk && reservedOk ? (observed as number) - (held as number) : null,
  };
  if (!creditsOk) {
    return {
      kind: 'rejected',
      code: 'BALANCE_INVALID',
      inDomain: false,
      invalid: 'credits',
      ...recorded,
    };
  }
  /** Reservations only matter to a debit; a credit never depends on them. */
  if (delta < 0 && !reservedOk) {
    return {
      kind: 'rejected',
      code: 'BALANCE_INVALID',
      inDomain: false,
      invalid: 'reserved',
      ...recorded,
    };
  }
  /** A counter below its reservations (drifted, or zeroed by the prune's clamp) is not trusted:
   * it would leave credits held by in-flight requests available to the debit. */
  if (delta < 0 && (observed as number) >= -delta && !coversReservations(held as number, live)) {
    return {
      kind: 'rejected',
      code: 'BALANCE_INVALID',
      inDomain: false,
      invalid: 'drift',
      ...recorded,
    };
  }
  if (delta < 0 && !hasRoomForDebit(observed as number, held as number, -delta)) {
    return {
      kind: 'rejected',
      code: 'INSUFFICIENT_BALANCE',
      inDomain: true,
      invalid: null,
      ...recorded,
    };
  }
  return { kind: 'applied', code: null, inDomain: true, invalid: null, ...recorded };
}

/**
 * `reservedCredits` at least the sum of the live reservations (expired ones are the prune's,
 * judged by the system clock like it). An amount that is not a non-negative number cannot be
 * summed, so the counter is not trusted either.
 */
function coversReservations(held: number, live: readonly Held[]): boolean {
  let sum = 0;
  for (const { amount } of live) {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
      return false;
    }
    sum += amount;
  }
  return held >= sum;
}

/** The reservations still live now (system clock, as the prune and the chat judge them). */
function liveReservations(reservations: readonly IBalanceReservation[], now: Date): Held[] {
  return reservations.filter((reservation) => new Date(reservation.expiresAt) > now);
}

/**
 * The reservation state a debit decision read, pinned: the same `reservedCredits` (in its domain,
 * or absent) and the same set of reservations, each by id, amount and the side of `now` it was on
 * (live or expired), plus the array's size, so a new admission is a change too. A renewal that
 * keeps a live reservation live changes nothing the decision used and still matches; a prune, a
 * release, an admission or an expired one renewed makes the write miss, and the caller re-reads.
 * Equality, ranges and `$size` only: no `$expr`.
 */
function reservationSnapshot(
  reserved: unknown,
  reservations: readonly IBalanceReservation[],
  now: Date,
): FilterQuery<IBalance>[] {
  const counter =
    reserved === undefined
      ? { reservedCredits: { $exists: false } }
      : { reservedCredits: reserved };
  const size =
    reservations.length === 0
      ? { $or: [{ reservations: { $exists: false } }, { reservations: { $size: 0 } }] }
      : { reservations: { $size: reservations.length } };
  return [
    RESERVED_IN_DOMAIN,
    counter,
    size,
    ...reservations.map(({ id, amount, expiresAt }) => ({
      reservations: {
        $elemMatch: {
          id,
          amount,
          expiresAt: new Date(expiresAt) > now ? { $gt: now } : { $lte: now },
        },
      },
    })),
  ];
}

/** A JS value in the safe numeric domain: what `lean()` reads from double/int/long in range. */
function inSafeDomain(value: unknown, bound: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= bound;
}

/**
 * `reservedCredits` as a number: a missing field is 0, like `reserveBalance`; anything present
 * that is not a safe non-negative number (null, decimal, array, NaN, ±Infinity, a negative) is out
 * of the domain (null). A negative reservation would add room the balance does not have.
 */
function reservedAmount(reserved: unknown): number | null {
  if (reserved === undefined) {
    return 0;
  }
  return inSafeDomain(reserved, Number.MAX_SAFE_INTEGER) && reserved >= 0 ? reserved : null;
}

/** The reservations of a balance already expired at `now`. */
function expiredReservations(balance: Pick<IBalance, 'reservations'>, now: Date) {
  return (balance.reservations ?? []).filter(
    (reservation) => new Date(reservation.expiresAt) <= now,
  );
}

/**
 * The balance as it reads once its expired reservations are pruned, for a plan that writes
 * nothing (the manual dry run). Mirrors `removeReservations`, one reservation at a time: a counter
 * missing or below the amount becomes 0, any other number loses the amount. A counter JS does not
 * read as a number, or NaN, gets the prune's `$inc` and stays out of the domain: the plan refuses
 * it, so it is left as it is.
 */
function withoutExpiredReservations<T extends Pick<IBalance, 'reservations' | 'reservedCredits'>>(
  balance: T,
  now: Date,
): T {
  const expired = expiredReservations(balance, now);
  const held: unknown = balance.reservedCredits === undefined ? 0 : balance.reservedCredits;
  if (expired.length === 0 || typeof held !== 'number' || Number.isNaN(held)) {
    return balance;
  }
  return {
    ...balance,
    reservations: (balance.reservations ?? []).filter((r) => !expired.includes(r)),
    reservedCredits: expired.reduce((rc, { amount }) => (rc < amount ? 0 : rc - amount), held),
  };
}

/**
 * A debit needs `tokenCredits ≥ amount` and `tokenCredits − reservedCredits ≥ amount`, like a chat
 * admission on 0.8.x (`reserveBalance`): credits held by in-flight requests are not available.
 * Expired reservations are pruned before the decision (`pruneExpiredReservations`).
 */
function hasRoomForDebit(credits: number, reserved: number, amount: number): boolean {
  return credits >= amount && credits - reserved >= amount;
}

/**
 * The numeric BSON types a balance field may be adjusted in. JS and Mongo must agree on the
 * domain: `lean()` reads double/int/long as JS numbers, while decimal128, arrays and objects are
 * not numbers in JS, so the filters exclude them explicitly (a bare `$type: 'number'` would
 * include decimal, and a range query would match an array element). Written as an `$or` of
 * single-type `$type` clauses and a `$nor` for arrays: no `$type` list and no `$not` around
 * `$type` (see `documentdb.spec.ts` and the fork policy test).
 */
function safeNumberClauses(field: 'tokenCredits' | 'reservedCredits'): FilterQuery<IBalance>[] {
  return [
    {
      $or: [
        { [field]: { $type: 'double' } },
        { [field]: { $type: 'int' } },
        { [field]: { $type: 'long' } },
      ],
    },
    { $nor: [{ [field]: { $type: 'array' } }] },
  ];
}

/** `reservedCredits` absent (0), or a safe non-negative number: the set `reservedAmount` accepts. */
const RESERVED_IN_DOMAIN: FilterQuery<IBalance> = {
  $or: [
    { reservedCredits: { $exists: false } },
    {
      $and: [
        ...safeNumberClauses('reservedCredits'),
        {
          reservedCredits: { $gte: 0, $lte: Number.MAX_SAFE_INTEGER },
        },
      ],
    },
  ],
};

/** `reservedCredits` that still leave room for a debit, against the pinned `tokenCredits`. */
function roomForDebit(credits: number, amount: number): FilterQuery<IBalance> {
  return {
    $or: [{ reservedCredits: { $exists: false } }, { reservedCredits: { $lte: credits - amount } }],
  };
}

/**
 * On a debit the reservations are pinned too: always in the domain, plus the room the decision
 * saw (apply) or its absence (a rejection caused by reservations). A rejection by `tokenCredits`
 * alone needs only the domain clause. Credits never depend on reservations.
 */
function reservationClausesFor(
  decision: ReturnType<typeof decisionFor>,
  credits: number,
  delta: number,
): FilterQuery<IBalance>[] {
  const amount = -delta;
  if (!decision.inDomain || delta > 0) {
    return [];
  }
  if (credits < amount) {
    return [RESERVED_IN_DOMAIN];
  }
  const room = roomForDebit(credits, amount);
  return decision.kind === 'applied'
    ? [RESERVED_IN_DOMAIN, room]
    : [RESERVED_IN_DOMAIN, { $nor: [room] }];
}

/** `tokenCredits` in the domain for this delta; its `$nor` is the "balance unreadable" class. */
function creditsInDomain(bound: number): FilterQuery<IBalance> {
  return {
    $and: [...safeNumberClauses('tokenCredits'), { tokenCredits: { $gte: -bound, $lte: bound } }],
  };
}

/**
 * T1 as one single-document compare-and-set: the marker and the credit move in the same update
 * (I1), with no aggregation pipeline (Amazon DocumentDB rejects pipeline updates; see
 * `documentdb.spec.ts`). The filter pins the observed `tokenCredits` exactly, and on a debit the
 * `reservedCredits` room the decision saw, when the state is in the domain. Each out-of-domain
 * class pins itself: an unreadable balance by `$nor` of its domain, and unreadable reservations
 * under a readable balance by that exact balance plus `$nor` of the reservation domain, so the
 * marker records the `tokenCredits` observed. The decision computed from the read is the one
 * written. Any change in between makes it miss, and the caller
 * re-reads. `'adminOps.id': {$ne}` and the cap clause make a second decision impossible. The
 * marker records the reservation and the available balance seen.
 */
export function decisionWrite(
  op: Pick<IAdminBalanceOperation, '_id' | 'balanceId' | 'deltaCredits' | 'transactionId'>,
  observed: unknown,
  nonce: string,
  markerCap: number,
  at: Date,
  reserved?: unknown,
  reservations?: readonly IBalanceReservation[],
): {
  filter: FilterQuery<IBalance>;
  update: UpdateQuery<IBalance>;
  decision: ReturnType<typeof decisionFor>;
  marker: IAdminBalanceOpMarker;
} {
  const now = new Date();
  const read = reservations ?? [];
  const live = liveReservations(read, now);
  const decision = decisionFor(observed, op.deltaCredits, reserved, live);
  const bound = domainBound(op.deltaCredits);
  const base = {
    _id: op.balanceId,
    'adminOps.id': { $ne: op._id },
    [`adminOps.${markerCap - 1}`]: { $exists: false },
  };
  const credits = observed as number;
  const pinnedCredits = [{ tokenCredits: credits }, ...safeNumberClauses('tokenCredits')];
  let filter: FilterQuery<IBalance>;
  const debitApplies = decision.kind === 'applied' && op.deltaCredits < 0;
  if (decision.inDomain) {
    filter = {
      ...base,
      $and: debitApplies
        ? [...pinnedCredits, ...reservationSnapshot(reserved, read, now)]
        : [...pinnedCredits, ...reservationClausesFor(decision, credits, op.deltaCredits)],
    };
  } else if (decision.invalid === 'drift') {
    filter = { ...base, $and: [...pinnedCredits, ...reservationSnapshot(reserved, read, now)] };
  } else if (decision.invalid === 'reserved') {
    filter = { ...base, $and: [...pinnedCredits, { $nor: [RESERVED_IN_DOMAIN] }] };
  } else {
    filter = { ...base, $nor: [creditsInDomain(bound)] };
  }
  const applied = decision.kind === 'applied';
  const before = decision.invalid === 'credits' ? null : credits;
  const after = applied ? credits + op.deltaCredits : before;
  const marker: IAdminBalanceOpMarker = {
    id: op._id,
    nonce,
    kind: decision.kind,
    code: decision.code,
    delta: op.deltaCredits,
    before,
    after,
    reserved: decision.reserved,
    available: decision.available,
    tx: applied ? op.transactionId : null,
    at,
  };
  const update: UpdateQuery<IBalance> = applied
    ? { $set: { tokenCredits: after as number }, $push: { adminOps: marker } }
    : { $push: { adminOps: marker } };
  return { filter, update, decision, marker };
}

/**
 * The manual closing of a stuck operation (design: "Closing a stuck operation by hand"), built
 * with the same functions as the code, so an operator never writes a filter by hand: the write
 * carries `$ne`, the cap clause, the safe-type domain and, on a debit, the reservation clauses. A
 * `BALANCE_INVALID` caused by `tokenCredits` has `before`/`after` null; one caused by
 * `reservedCredits` (out of its domain, or below the reservations) keeps the `tokenCredits`
 * observed. Expired reservations are the caller's to
 * prune (or, in a dry run, to plan as pruned) before this runs. Returns what to do; it writes
 * nothing.
 */
export function planManualDecision(
  op: Pick<IAdminBalanceOperation, '_id' | 'balanceId' | 'deltaCredits' | 'transactionId'>,
  balance: Pick<IBalance, 'tokenCredits' | 'adminOps' | 'reservedCredits' | 'reservations'> | null,
  operator: string,
  at: Date = new Date(),
):
  | { action: 'none-balance-deleted' }
  | { action: 'none-already-decided'; marker: IAdminBalanceOpMarker }
  | { action: 'none-marker-limit' }
  | {
      action: 'write';
      filter: FilterQuery<IBalance>;
      update: UpdateQuery<IBalance>;
      decision: ReturnType<typeof decisionFor>;
    } {
  if (!balance) {
    return { action: 'none-balance-deleted' };
  }
  const markers = balance.adminOps ?? [];
  const marker = markers.find((entry) => entry.id === op._id);
  if (marker) {
    return { action: 'none-already-decided', marker };
  }
  if (markers.length >= MARKER_CAP) {
    return { action: 'none-marker-limit' };
  }
  const { filter, update, decision } = decisionWrite(
    op,
    balance.tokenCredits,
    `manual:${operator}`,
    MARKER_CAP,
    at,
    balance.reservedCredits,
    balance.reservations,
  );
  return { action: 'write', filter, update, decision };
}

type QueueName = 'pending' | 'ledger' | 'audit';
const QUEUE_NAMES: readonly QueueName[] = ['pending', 'ledger', 'audit'];

/** Each queue's partial-index field (`flag`) and membership filter. */
const QUEUE_SPECS: Record<
  QueueName,
  { flag: 'state' | 'ledgerDue' | 'auditDue'; filter: FilterQuery<IAdminBalanceOperation> }
> = {
  pending: { flag: 'state', filter: { state: 'pending' } },
  ledger: { flag: 'ledgerDue', filter: { ledgerDue: true } },
  audit: { flag: 'auditDue', filter: { auditDue: true } },
};

/** Per-queue scheduling fields, e.g. `ledgerNextAt`, `ledgerFailures`, `ledgerDueSince`. */
function queueFields(name: QueueName) {
  return {
    nextAt: `${name}NextAt` as const,
    failures: `${name}Failures` as const,
    dueSince: `${name}DueSince` as const,
    lastError: `${name}LastError` as const,
  };
}

/**
 * A queue's selection and age queries, built separately so a failure in one never touches the
 * other. With `hinted`, each is pinned to its partial index: two indexes share the queue's prefix
 * and the planner must never pick one that sorts in memory.
 */
function selectionQuery(
  Operation: Model<IAdminBalanceOperation>,
  name: QueueName,
  now: Date,
  hinted: boolean,
) {
  const { flag, filter } = QUEUE_SPECS[name];
  const { nextAt } = queueFields(name);
  const query = Operation.find({ ...filter, [nextAt]: { $lte: now } }).sort({ [nextAt]: 1 });
  return hinted ? query.hint({ [flag]: 1, [nextAt]: 1 }) : query;
}

function oldestQuery(Operation: Model<IAdminBalanceOperation>, name: QueueName, hinted: boolean) {
  const { flag, filter } = QUEUE_SPECS[name];
  const { dueSince } = queueFields(name);
  const query = Operation.findOne({ ...filter, [dueSince]: { $ne: null } }).sort({
    [dueSince]: 1,
  });
  return hinted ? query.hint({ [flag]: 1, [dueSince]: 1 }) : query;
}

/** Test-only: the hinted queries the sweeper runs for a queue, for `explain` checks. */
export function adminBalanceSweepQueriesForTest(
  mongoose: typeof import('mongoose'),
  name: QueueName,
  now: Date,
): {
  selection: Query<IAdminBalanceOperation[], IAdminBalanceOperation>;
  oldest: Query<IAdminBalanceOperation | null, IAdminBalanceOperation>;
} {
  const Operation = mongoose.models.AdminBalanceOperation as Model<IAdminBalanceOperation>;
  return {
    selection: selectionQuery(Operation, name, now, true),
    oldest: oldestQuery(Operation, name, true),
  };
}

export function createAdminBalanceOperationMethods(
  mongoose: typeof import('mongoose'),
  deps: AdminBalanceOperationDeps = {},
): AdminBalanceOperationMethods {
  const markerCap = MARKER_CAP;
  const clock = deps.clock ?? (() => new Date());
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const models = () => ({
    Balance: mongoose.models.Balance as Model<IBalance>,
    Operation: mongoose.models.AdminBalanceOperation as Model<IAdminBalanceOperation>,
    Transaction: mongoose.models.Transaction as Model<ITransaction>,
  });

  /**
   * Leaves `pending` for a final state (T1c, T2, T3). Filtered on `state:'pending'`, so exactly
   * one caller wins (I7); a loser re-reads the winner's result. When that re-read fails there is
   * no fabricated answer: the caller reports OUTCOME_UNKNOWN and the sweeper converges.
   */
  async function leavePending(
    op: IAdminBalanceOperation,
    fields: Partial<IAdminBalanceOperation>,
  ): Promise<{ op: IAdminBalanceOperation; won: boolean }> {
    const { Operation } = models();
    const now = clock();
    const graceEnd = new Date(now.getTime() + SWEEP_GRACE_MS);
    const settled = await Operation.findOneAndUpdate(
      { _id: op._id, state: 'pending' },
      {
        $unset: { stuckSince: '', pendingLastError: '' },
        $set: {
          ...fields,
          finalizedAt: now,
          auditDue: true,
          auditNextAt: graceEnd,
          auditDueSince: now,
          auditFailures: 0,
          ...(fields.ledgerDue
            ? { ledgerNextAt: graceEnd, ledgerDueSince: now, ledgerFailures: 0 }
            : {}),
        },
      },
      { new: true },
    ).lean<IAdminBalanceOperation>();
    if (settled) {
      return { op: settled, won: true };
    }
    const current = await Operation.findById(op._id).lean<IAdminBalanceOperation>();
    if (!current || current.state === 'pending') {
      throw new Error(`could not settle ${op._id}`);
    }
    return { op: current, won: false };
  }

  /** T2: copies the marker into the operation; the ledger follows through `ledgerDue` (I4). */
  async function finalizeFromMarker(
    op: IAdminBalanceOperation,
    marker: IAdminBalanceOpMarker,
  ): Promise<IAdminBalanceOperation> {
    const { op: settled } = await leavePending(op, markerFields(marker));
    return settled;
  }

  /**
   * Convergence of one pending operation (design §a): read the balance, then void (T3),
   * finalize from the marker (T2), reject at the cap (T1c) or write a decision (T1). A write
   * that throws is never repeated blindly: the next round re-reads the marker first.
   */
  /**
   * Convergence of one pending operation (design §a). A decision this call wrote
   * (`modifiedCount === 1`) is finalized at once from the marker it wrote, in any round; if that
   * finalization keeps failing, the answer is still the decision, built from the marker
   * (`persisted: false`), and the sweeper finalizes it later. A miss means the balance moved and
   * the next round re-reads. A write that throws is never repeated blindly: the next round
   * re-reads the marker first.
   */
  async function converge(
    op: IAdminBalanceOperation,
    options: ConvergeOptions,
  ): Promise<{ op: IAdminBalanceOperation; byThisCall: boolean; persisted: boolean } | null> {
    const { Balance } = models();
    const { nonce } = options;
    let pruned = false;
    for (let round = 0; round <= MAX_DECISION_ROUNDS; round++) {
      const balance = await Balance.findOne({ _id: op.balanceId })
        .select('+adminOps +reservedCredits +reservations')
        .lean<IBalance>();
      if (!balance) {
        const voided = await leavePending(op, { state: 'void', voidReason: 'BALANCE_DELETED' });
        return { op: voided.op, byThisCall: voided.won, persisted: true };
      }
      const markers = balance.adminOps ?? [];
      const marker = markers.find((entry) => entry.id === op._id);
      if (marker) {
        const finalized = await finalizeWithMarker(op, marker, options);
        return finalized && { ...finalized, byThisCall: marker.nonce === nonce };
      }
      if (markers.length >= markerCap) {
        const rejected = await leavePending(op, {
          state: 'rejected',
          rejectCode: 'MARKER_LIMIT',
          decidedAt: clock(),
        });
        return { op: rejected.op, byThisCall: rejected.won, persisted: true };
      }
      if (round === MAX_DECISION_ROUNDS) {
        break;
      }
      if (op.deltaCredits < 0 && !pruned && (await pruneExpiredReservations(balance))) {
        pruned = true;
        round--;
        continue;
      }
      const write = decisionWrite(
        op,
        balance.tokenCredits,
        nonce,
        markerCap,
        clock(),
        balance.reservedCredits,
        balance.reservations,
      );
      let wrote = false;
      try {
        wrote = (await Balance.updateOne(write.filter, write.update)).modifiedCount === 1;
      } catch (error) {
        options.diag.error = error;
        logger.warn(`[adminBalanceOperation] decision write failed for ${op._id}`, error);
      }
      if (wrote) {
        const finalized = await finalizeWithMarker(op, write.marker, options);
        return finalized && { ...finalized, byThisCall: true };
      }
      /** The write pins what it read, so a busy chat can make it miss: let a burst pass. */
      await sleep(DECISION_RETRY_MS * (1 + Math.random()));
    }
    return null;
  }

  /**
   * One rule for every path that holds the operation's marker (its own write, another call's,
   * a client replay, the sweeper): T2 is tried up to 3 times with short waits, and if it still
   * fails the answer comes from the marker (`persisted: false`) while the operation stays
   * `pending` for the sweeper. OUTCOME_UNKNOWN exists only when there is no marker.
   */
  async function finalizeWithMarker(
    op: IAdminBalanceOperation,
    marker: IAdminBalanceOpMarker,
    options: ConvergeOptions,
  ): Promise<{ op: IAdminBalanceOperation; persisted: boolean } | null> {
    const { Operation } = models();
    const delays = options.retryT2 ? FINALIZE_RETRY_DELAYS_MS : [];
    const attempts = delays.length + 1;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        return { op: await finalizeFromMarker(op, marker), persisted: true };
      } catch (error) {
        options.diag.error = error;
        logger.warn(
          `[adminBalanceOperation] finalize of ${op._id} failed (attempt ${attempt}/${attempts})`,
          error,
        );
      }
      if (attempt < attempts) {
        await sleep(delays[attempt - 1]);
      }
    }
    if (marker.nonce === options.nonce) {
      return { op: operationFromMarker(op, marker), persisted: false };
    }
    /** Another call's marker: answer from it only if the operation is confirmed still pending.
     * T2 may have lost to another finalization (even T3, `void`), so without that confirmation
     * the outcome is unknown. */
    try {
      const current = await Operation.findById(op._id).lean<IAdminBalanceOperation>();
      if (current?.state === 'pending') {
        return { op: operationFromMarker(current, marker), persisted: false };
      }
      if (current) {
        return { op: current, persisted: true };
      }
    } catch (error) {
      options.diag.error = error;
      logger.warn(`[adminBalanceOperation] could not re-read ${op._id} after T2 failed`, error);
    }
    return null;
  }

  /**
   * Before a debit decision, prunes the balance's expired reservations with the chat's own write
   * (`removeReservations`, shared with `reserveBalance`): each one is pulled and its amount
   * released only while it is still there, unchanged and expired, and `reservedCredits` never goes
   * below 0. Returns whether any was expired, so the caller re-reads. A failure is logged and the
   * decision then counts it, which is conservative. Expiry is judged by the system clock, never
   * the injectable `clock()`: the chat writes `expiresAt` from real time, and a clock running
   * ahead would release a live reservation.
   */
  async function pruneExpiredReservations(balance: IBalance): Promise<boolean> {
    const { Balance } = models();
    const now = new Date();
    const expired = expiredReservations(balance, now);
    if (expired.length === 0) {
      return false;
    }
    try {
      await removeReservations(Balance, { _id: balance._id }, expired, now);
    } catch (error) {
      logger.warn(
        `[adminBalanceOperation] could not prune the reservations of ${balance._id}`,
        error,
      );
    }
    return true;
  }

  /** T4: the ledger row's `_id` is the pre-generated `transactionId`, so E11000 means it exists. */
  async function recordLedger(op: IAdminBalanceOperation): Promise<IAdminBalanceOperation> {
    if (op.state !== 'applied' || !op.ledgerDue) {
      return op;
    }
    const { Operation, Transaction } = models();
    try {
      await Transaction.create({
        _id: op.transactionId,
        user: op.user,
        tokenType: 'credits',
        context: ADMIN_ADJUSTMENT_CONTEXT,
        rawAmount: op.deltaCredits,
        rate: 1,
        tokenValue: op.deltaCredits,
      });
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
    }
    await Operation.updateOne(
      { _id: op._id, ledgerDue: true },
      { $set: { ledgerDue: false, ledgerFailures: 0 }, $unset: { ledgerLastError: '' } },
    );
    return { ...op, ledgerDue: false };
  }

  /**
   * T5: the flag is cleared only after the entry is written (at least once), and the entry's
   * idempotency key makes the append exactly once (I3).
   */
  async function recordAudit(op: IAdminBalanceOperation): Promise<IAdminBalanceOperation> {
    if (!op.auditDue || op.state === 'pending') {
      return op;
    }
    const { Operation } = models();
    if (deps.recordAuditEntry) {
      const applied = op.state === 'applied';
      const entry = await deps.recordAuditEntry(
        {
          action: 'balance.adjusted',
          outcome: AUDIT_OUTCOME[op.state],
          severity: 'warning',
          actor: {
            type: 'user',
            id: op.requestedBy.id,
            name: op.requestedBy.name ?? op.requestedBy.email ?? op.requestedBy.id,
          },
          target: { type: 'user', id: op.user.toString(), name: op.userEmail ?? undefined },
          metadata: {
            operationId: op._id,
            state: op.state,
            deltaCredits: op.deltaCredits,
            balanceBefore: op.balanceBefore ?? null,
            balanceAfter: op.balanceAfter ?? null,
            balanceReserved: op.balanceReserved ?? null,
            balanceAvailable: op.balanceAvailable ?? null,
            rejectCode: op.rejectCode ?? null,
            voidReason: op.voidReason ?? null,
            transactionId: applied ? op.transactionId.toString() : null,
            onBehalfOf: op.onBehalfOf?.email ?? null,
            reason: op.reason,
          },
          idempotencyKey: adminBalanceAuditKey(op._id),
          tenantId: op.tenantId,
        },
        { failClosed: true },
      );
      if (!entry) {
        throw new Error(`audit entry for ${op._id} was not written`);
      }
    }
    await Operation.updateOne(
      { _id: op._id, auditDue: true },
      { $set: { auditDue: false, auditFailures: 0 }, $unset: { auditLastError: '' } },
    );
    return { ...op, auditDue: false };
  }

  /** Inline T4 and T5 for the request's own operation; a failure leaves the flag for the sweeper. */
  async function completeOutbox(op: IAdminBalanceOperation): Promise<IAdminBalanceOperation> {
    let current = op;
    try {
      current = await recordLedger(current);
    } catch (error) {
      logger.warn(`[adminBalanceOperation] ledger write deferred for ${op._id}`, error);
    }
    try {
      current = await recordAudit(current);
    } catch (error) {
      logger.warn(`[adminBalanceOperation] audit write deferred for ${op._id}`, error);
    }
    return current;
  }

  /**
   * Records a replay in ONE atomic update on a per-source key (`replayLog.<hash of caller and
   * origin>`): `$inc` the count, `$set` the last time, `$min` the first time. Two identical
   * concurrent retries give one entry with count 2. Past 20 sources, the least recently active
   * are removed one by one, each only if its `lastAt` is still the one read, so an entry bumped
   * meanwhile survives. No aggregation pipeline (DocumentDB compatibility).
   */
  async function recordReplay(
    op: IAdminBalanceOperation,
    input: AdminBalanceAdjustmentInput,
  ): Promise<IAdminBalanceOperation> {
    const { Operation } = models();
    const now = clock();
    const path = `replayLog.${replayKey(input)}`;
    try {
      const updated = await Operation.findOneAndUpdate(
        { _id: op._id },
        {
          $inc: { [`${path}.count`]: 1 },
          $set: {
            [`${path}.lastAt`]: now,
            [`${path}.requestedBy`]: input.requestedBy,
            [`${path}.onBehalfOf`]: input.onBehalfOf ?? null,
          },
          $min: { [`${path}.at`]: now },
        },
        { new: true },
      ).lean<IAdminBalanceOperation>();
      if (!updated) {
        return op;
      }
      await pruneReplays(updated, replayKey(input));
      return updated;
    } catch (error) {
      logger.warn(`[adminBalanceOperation] could not record replay of ${op._id}`, error);
      return op;
    }
  }

  /**
   * Past 20 sources, removes the least recently active, never the key this call just wrote.
   * Each `$unset` is filtered on the `lastAt` read, so an entry bumped meanwhile survives; the
   * returned object loses only the entries whose `$unset` matched. A failure here never loses the
   * replay just recorded.
   */
  async function pruneReplays(updated: IAdminBalanceOperation, ownKey: string): Promise<void> {
    const { Operation } = models();
    const log = (updated.replayLog ?? {}) as Record<string, AdminBalanceReplay>;
    const others = replaysByLastAt(updated).filter(([key]) => key !== ownKey);
    const excess = others.slice(0, Math.max(0, others.length + 1 - ADMIN_OP_REPLAY_LIMIT));
    for (const [key, entry] of excess) {
      try {
        const result = await Operation.updateOne(
          { _id: updated._id, [`replayLog.${key}.lastAt`]: entry.lastAt },
          { $unset: { [`replayLog.${key}`]: '' } },
        );
        if (result.modifiedCount === 1) {
          delete log[key];
        }
      } catch (error) {
        logger.warn(
          `[adminBalanceOperation] could not prune replay ${key} of ${updated._id}`,
          error,
        );
      }
    }
  }

  /**
   * The request names the operation's user when its `userId` is that user, or its e-mail
   * resolves to that user. When the e-mail resolves to nobody (user deleted), the operation's
   * e-mail snapshot is the last resort.
   */
  async function namesSameUser(
    target: AdminBalanceTarget,
    op: IAdminBalanceOperation,
    gate: AdminBalanceAdjustmentGate,
  ): Promise<boolean> {
    const userId = op.user.toString();
    if ('userId' in target) {
      return target.userId.toLowerCase() === userId;
    }
    const resolved = await gate.resolveUser(target);
    if (resolved) {
      return resolved.id === userId;
    }
    return target.email.toLowerCase() === op.userEmail?.toLowerCase();
  }

  async function settle(op: IAdminBalanceOperation, nonce: string, replayed: boolean) {
    let converged: Awaited<ReturnType<typeof converge>>;
    try {
      converged = await converge(op, { nonce, retryT2: true, diag: {} });
    } catch (error) {
      logger.error(`[adminBalanceOperation] convergence failed for ${op._id}`, error);
      converged = null;
    }
    if (!converged) {
      return { ok: false as const, code: 'OUTCOME_UNKNOWN' as const };
    }
    const done = converged.persisted ? await completeOutbox(converged.op) : converged.op;
    return {
      ok: true as const,
      receipt: toReceipt(done),
      replayed: replayed || !converged.byThisCall,
    };
  }

  /** An existing operation answers from itself; the gate is never consulted again. */
  async function continueExisting(
    existing: IAdminBalanceOperation,
    input: AdminBalanceAdjustmentInput,
    gate: AdminBalanceAdjustmentGate,
    nonce: string,
  ): Promise<AdminBalanceAdjustmentResult> {
    const sameUser = await namesSameUser(input.target, existing, gate);
    const hash = adminBalanceRequestHash({ ...input, userId: existing.user.toString() });
    if (!sameUser || hash !== existing.requestHash) {
      return { ok: false, code: 'OPERATION_CONFLICT' };
    }
    const op = await recordReplay(existing, input);
    if (op.state !== 'pending') {
      return { ok: true, receipt: toReceipt(await completeOutbox(op)), replayed: true };
    }
    return settle(op, nonce, false);
  }

  async function insertOperation(
    input: AdminBalanceAdjustmentInput,
    user: { id: string; email?: string },
    progress: { mayHaveWritten: boolean },
  ): Promise<AdminBalanceAdjustmentResult | IAdminBalanceOperation | 'exists'> {
    const { Balance, Operation } = models();
    const balances = await Balance.find({ user: user.id })
      .select('_id')
      .limit(2)
      .lean<{ _id: Types.ObjectId }[]>();
    if (balances.length === 0) {
      return { ok: false, code: 'BALANCE_NOT_INITIALIZED' };
    }
    if (balances.length > 1) {
      return { ok: false, code: 'MULTIPLE_BALANCES' };
    }
    const now = clock();
    try {
      const created = await Operation.create({
        _id: input.operationId,
        user: user.id,
        userEmail: user.email,
        balanceId: balances[0]._id,
        deltaCredits: input.deltaCredits,
        reason: input.reason,
        requestedBy: input.requestedBy,
        onBehalfOf: input.onBehalfOf,
        requestHash: adminBalanceRequestHash({ ...input, userId: user.id }),
        state: 'pending',
        transactionId: new mongoose.Types.ObjectId(),
        ledgerDue: false,
        auditDue: false,
        createdAt: now,
        pendingNextAt: new Date(now.getTime() + SWEEP_GRACE_MS),
        pendingDueSince: now,
      });
      progress.mayHaveWritten = true;
      return created.toObject<IAdminBalanceOperation>();
    } catch (error) {
      const invalid = clientSideRejection(error);
      if (invalid) {
        return { ok: false, code: 'INVALID_REQUEST', field: invalid };
      }
      progress.mayHaveWritten = true;
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
      return 'exists';
    }
  }

  /**
   * One read of the operation: existing (answers from itself) or new (gate, insert, decide).
   * An unexpected failure before this request reached the server with a write is
   * SERVICE_UNAVAILABLE ("this request recorded nothing; repeat with the SAME operationId": an
   * earlier request may have recorded it). From the insert on it is OUTCOME_UNKNOWN ("recorded
   * or maybe recorded, not decided"). Both are repeated with the same id, never a new one.
   */
  async function applyAdminBalanceAdjustment(
    input: AdminBalanceAdjustmentInput,
    gate: AdminBalanceAdjustmentGate,
  ): Promise<AdminBalanceAdjustmentResult> {
    const progress = { mayHaveWritten: false };
    try {
      return await applyOnce(input, gate, progress);
    } catch (error) {
      logger.error(`[adminBalanceOperation] adjustment ${input.operationId} failed`, error);
      return {
        ok: false,
        code: progress.mayHaveWritten ? 'OUTCOME_UNKNOWN' : 'SERVICE_UNAVAILABLE',
      };
    }
  }

  async function applyOnce(
    input: AdminBalanceAdjustmentInput,
    gate: AdminBalanceAdjustmentGate,
    progress: { mayHaveWritten: boolean },
  ): Promise<AdminBalanceAdjustmentResult> {
    const { Operation } = models();
    const nonce = randomUUID();
    const existing = await Operation.findById(input.operationId).lean<IAdminBalanceOperation>();
    if (existing) {
      progress.mayHaveWritten = true;
      return continueExisting(existing, input, gate, nonce);
    }

    const refused = await gate.checkFirstDecision();
    if (refused) {
      return { ok: false, code: refused };
    }
    const user = await gate.resolveUser(input.target);
    if (!user) {
      return { ok: false, code: 'USER_NOT_FOUND' };
    }
    const inserted = await insertOperation(input, user, progress);
    if (inserted === 'exists') {
      const raced = await Operation.findById(input.operationId).lean<IAdminBalanceOperation>();
      return raced
        ? continueExisting(raced, input, gate, nonce)
        : { ok: false, code: 'OPERATION_CONFLICT' };
    }
    if ('ok' in inserted) {
      return inserted;
    }
    return settle(inserted, nonce, false);
  }

  async function getAdminBalanceAdjustment(
    operationId: string,
  ): Promise<AdminBalanceReceipt | null> {
    const { Operation } = models();
    const op = await Operation.findById(operationId).lean<IAdminBalanceOperation>();
    return op ? toReceipt(op) : null;
  }

  async function listAppliedAdminBalanceAdjustments({
    requestedById,
    decidedSince,
    decidedUntil,
    limit,
    afterDecidedAt,
    afterOperationId,
  }: {
    requestedById: string;
    decidedSince: Date;
    /** Upper bound of the window: the pass's start instant, so a long sweep never
     *  chases operations decided while it runs. */
    decidedUntil?: Date;
    limit: number;
    /** Keyset cursor: the last row of the previous page. decidedAt alone ties on
     *  same-instant decisions and silently drops everything past page size. */
    afterDecidedAt?: Date;
    afterOperationId?: string;
  }): Promise<AdminBalanceReceipt[]> {
    const { Operation } = models();
    const window: FilterQuery<IAdminBalanceOperation> = { $gte: decidedSince };
    if (decidedUntil) {
      window.$lte = decidedUntil;
    }
    const query: FilterQuery<IAdminBalanceOperation> = {
      'requestedBy.id': requestedById,
      state: 'applied',
      /* auditDue ops have a PENDING retry of the original write — the reconcile must
         not reconstruct entries the outbox will write (and dedupe hides the race). */
      auditDue: false,
      decidedAt: window,
    };
    if (afterDecidedAt && afterOperationId) {
      query.$or = [
        { decidedAt: { $gt: afterDecidedAt } },
        { decidedAt: afterDecidedAt, _id: { $gt: afterOperationId } },
      ];
    }
    const ops = await Operation.find(query)
      .sort({ decidedAt: 1, _id: 1 })
      .limit(limit)
      .lean<IAdminBalanceOperation[]>();
    return ops.map(toReceipt);
  }

  async function listAdminBalanceAuditRequesters({
    decidedSince,
    decidedUntil,
  }: {
    decidedSince: Date;
    decidedUntil: Date;
  }): Promise<AdminBalanceAuditRequester[]> {
    const { Operation } = models();
    const rows = await Operation.aggregate<{ _id: string; auditPending: number }>([
      { $match: { state: 'applied', decidedAt: { $gte: decidedSince, $lte: decidedUntil } } },
      {
        $group: {
          _id: '$requestedBy.id',
          auditPending: { $sum: { $cond: [{ $eq: ['$auditDue', true] }, 1, 0] } },
        },
      },
      { $sort: { _id: 1 } },
    ]);
    return rows
      .filter((row) => typeof row._id === 'string' && row._id !== '')
      .map((row) => ({ requestedById: row._id, auditPending: row.auditPending }));
  }

  /** Each operation is read and written inside its own tenant, balance read included. */
  function inTenant<T>(op: IAdminBalanceOperation, task: () => Promise<T>): Promise<T> {
    return op.tenantId ? tenantStorage.run({ tenantId: op.tenantId }, async () => task()) : task();
  }

  /**
   * The sweeper's queries rely on the partial indexes. They are created explicitly at the start
   * of the first tick (autoIndex may be off or still building at boot); a failure is logged and
   * retried on the next tick, and the queries fall back to running without `hint`.
   */
  let indexesReady: Promise<boolean> | null = null;
  /** When the last failed build allows the next attempt (`INDEX_RETRY_AFTER_MS`). */
  let indexRetryAt = 0;
  /**
   * Round 8 shipped `stuckSince` as `null`, with a `$type: 'date'` partial index under the
   * default name (`stuckSince_1`). The nulls are unset here; the old index is dropped by
   * `syncIndexes`, which removes indexes the schema no longer declares before creating the
   * current ones (`stuckSince_exists_1`). Idempotent; runs once per process.
   */
  async function migrateStuckSince(): Promise<void> {
    const { Operation } = models();
    await Operation.updateMany({ stuckSince: { $type: 'null' } }, { $unset: { stuckSince: '' } });
  }

  function ensureIndexes(): Promise<boolean> {
    if (!indexesReady && clock().getTime() < indexRetryAt) {
      return Promise.resolve(false);
    }
    if (!indexesReady) {
      const { Operation } = models();
      indexesReady = Operation.init()
        .catch(() => undefined)
        .then(() => migrateStuckSince())
        .then(() =>
          buildIndexWithRetry(() => Operation.syncIndexes(), 'syncIndexes(AdminBalanceOperation)', {
            peerBuildDeadlineMs: deps.indexBuildDeadlineMs ?? INDEX_BUILD_DEADLINE_MS,
            ...(deps.indexBuildPollMs != null ? { peerBuildPollMs: deps.indexBuildPollMs } : {}),
          }),
        )
        .then(
          () => true,
          (error) => {
            logger.error('[adminBalanceOperation] could not create the sweeper indexes', error);
            indexesReady = null;
            indexRetryAt = clock().getTime() + INDEX_RETRY_AFTER_MS;
            return false;
          },
        );
    }
    return indexesReady;
  }

  /** Runs a hinted query; if the hint is refused (index missing), warns and runs it unhinted. */
  async function withHintFallback<T>(
    label: string,
    run: (hinted: boolean) => Promise<T>,
  ): Promise<T> {
    try {
      return await run(true);
    } catch (error) {
      logger.warn(
        `[adminBalanceOperation] ${label}: hinted query failed, retrying without hint`,
        error,
      );
      return run(false);
    }
  }

  /**
   * The delay counts from the moment of the failure, not from the start of the tick. The reason
   * is kept in `<queue>LastError` (code and message only, cleared when that queue succeeds). A
   * pending operation reaching `PENDING_ALERT_TICKS` failed sweeps gets `stuckSince`; the error
   * log is written once, on that transition, and only after `stuckSince` was stored. It is only
   * reported, never closed without a decision.
   */
  async function backOff(
    op: IAdminBalanceOperation,
    name: QueueName,
    reason: string,
  ): Promise<void> {
    const { Operation } = models();
    const { nextAt, failures, lastError } = queueFields(name);
    const now = clock();
    const count = (op[failures] ?? 0) + 1;
    const delay = Math.min(SWEEP_BACKOFF_BASE_MS * 2 ** (count - 1), SWEEP_BACKOFF_MAX_MS);
    try {
      await Operation.updateOne(
        { _id: op._id, ...QUEUE_SPECS[name].filter },
        {
          $set: { [nextAt]: new Date(now.getTime() + delay), [lastError]: reason },
          $inc: { [failures]: 1 },
        },
      );
    } catch (error) {
      logger.error(`[adminBalanceOperation] could not back off ${op._id}`, error);
      return;
    }
    if (name !== 'pending' || count < PENDING_ALERT_TICKS) {
      return;
    }
    try {
      const marked = await Operation.updateOne(
        { _id: op._id, state: 'pending', stuckSince: { $exists: false } },
        { $set: { stuckSince: now } },
      );
      if (marked.modifiedCount === 1) {
        logger.error(
          `[adminBalanceOperation] ${op._id} is stuck: ${count} failed sweeps, last reason: ${reason}`,
        );
      }
    } catch (error) {
      logger.error(`[adminBalanceOperation] could not mark ${op._id} as stuck`, error);
    }
  }

  /**
   * One queue, each step isolated: a failing selection ends this queue only, a failing item backs
   * off on its own fields and the next item goes on, and the age query never fails anything.
   */
  async function sweepQueue(
    name: QueueName,
    work: (op: IAdminBalanceOperation) => Promise<boolean>,
    now: Date,
    batch: number,
  ): Promise<AdminBalanceSweepQueueReport> {
    const { Operation } = models();
    let due: IAdminBalanceOperation[];
    try {
      due = await withHintFallback(`${name} selection`, (hinted) =>
        selectionQuery(Operation, name, now, hinted)
          .limit(batch)
          .lean<IAdminBalanceOperation[]>()
          .exec(),
      );
    } catch (error) {
      logger.error(`[adminBalanceOperation] ${name} queue selection failed`, error);
      return { processed: 0, failed: 0, oldestAgeMs: null, error: true };
    }
    let failed = 0;
    for (const op of due) {
      let reason: string | null = null;
      try {
        if (!(await inTenant(op, () => work(op)))) {
          reason = 'not completed';
        }
      } catch (error) {
        reason = describeError(error);
        logger.warn(`[adminBalanceOperation] sweep ${name} failed for ${op._id}`, error);
      }
      if (reason != null) {
        failed++;
        await inTenant(op, () => backOff(op, name, reason as string)).catch((error) =>
          logger.error(`[adminBalanceOperation] backoff failed for ${op._id}`, error),
        );
      }
    }
    let oldestAgeMs: number | null = null;
    try {
      const { dueSince } = queueFields(name);
      const oldest = await withHintFallback(`${name} age`, (hinted) =>
        oldestQuery(Operation, name, hinted)
          .select(dueSince)
          .lean<Partial<IAdminBalanceOperation>>()
          .exec(),
      );
      const since = oldest?.[dueSince];
      oldestAgeMs = since ? now.getTime() - new Date(since).getTime() : null;
      if (oldestAgeMs != null && oldestAgeMs > SWEEP_GRACE_MS * 2) {
        logger.warn(
          `[adminBalanceOperation] ${name} queue: oldest item is ${Math.round(oldestAgeMs / 1000)}s old`,
        );
      }
    } catch (error) {
      logger.error(`[adminBalanceOperation] ${name} queue age query failed`, error);
    }
    return { processed: due.length, failed, oldestAgeMs };
  }

  function queueWork(
    nonce: string,
  ): Record<QueueName, (op: IAdminBalanceOperation) => Promise<boolean>> {
    return {
      pending: async (op) => {
        /** One T2 attempt per item: the 50/200 ms waits are for client calls only. */
        const diag: { error?: unknown } = {};
        const converged = await converge(op, { nonce, retryT2: false, diag });
        if (converged?.persisted) {
          await completeOutbox(converged.op);
          return true;
        }
        throw (
          diag.error ??
          new Error(
            `no decision within ${MAX_DECISION_ROUNDS} rounds (the balance kept moving between read and write)`,
          )
        );
      },
      ledger: async (op) => {
        await recordLedger(op);
        return true;
      },
      audit: async (op) => {
        await recordAudit(op);
        return true;
      },
    };
  }

  async function sweepAdminBalanceOperations(
    options: { now?: Date; batch?: number } = {},
  ): Promise<AdminBalanceSweepReport> {
    await ensureIndexes();
    const now = options.now ?? clock();
    const batch = options.batch ?? SWEEP_BATCH;
    const work = queueWork(`sweep:${randomUUID()}`);
    const report = {} as AdminBalanceSweepReport;
    for (const name of QUEUE_NAMES) {
      try {
        report[name] = await sweepQueue(name, work[name], now, batch);
      } catch (error) {
        logger.error(`[adminBalanceOperation] ${name} queue failed`, error);
        report[name] = { processed: 0, failed: 0, oldestAgeMs: null, error: true };
      }
    }
    return report;
  }

  async function closeStuckAdminBalanceOperation({
    operationId,
    operator,
    apply,
  }: {
    operationId: string;
    operator: string;
    apply: boolean;
  }) {
    const { Balance, Operation } = models();
    const op = await runAsSystem(async () =>
      Operation.findById(operationId).lean<IAdminBalanceOperation>(),
    );
    if (!op) {
      return { action: 'not-found' as const };
    }
    if (op.state !== 'pending') {
      return { action: 'already-final' as const, state: op.state };
    }
    const scoped = <T>(task: () => Promise<T>): Promise<T> =>
      op.tenantId
        ? tenantStorage.run({ tenantId: op.tenantId }, async () => task())
        : runAsSystem(task);
    const read = () =>
      Balance.findOne({ _id: op.balanceId })
        .select('+adminOps +reservedCredits +reservations')
        .lean<IBalance>();
    return scoped(async () => {
      let balance = await read();
      /**
       * The same state as the automatic convergence: expired reservations do not count against a
       * debit. With `apply` they are pruned for real and the balance re-read; a dry run plans on
       * the balance as it would read after the prune and writes nothing.
       */
      if (balance && op.deltaCredits < 0) {
        if (!apply) {
          balance = withoutExpiredReservations(balance, new Date());
        } else if (await pruneExpiredReservations(balance)) {
          balance = await read();
        }
      }
      const plan = planManualDecision(op, balance, operator, clock());
      const planned = { action: 'planned' as const, operation: op, plan };
      if (plan.action !== 'write' || !apply) {
        return { ...planned, written: null };
      }
      const result = await Balance.updateOne(plan.filter, plan.update);
      return { ...planned, written: result.modifiedCount === 1 };
    });
  }

  return {
    applyAdminBalanceAdjustment,
    getAdminBalanceAdjustment,
    listAppliedAdminBalanceAdjustments,
    listAdminBalanceAuditRequesters,
    sweepAdminBalanceOperations,
    closeStuckAdminBalanceOperation,
  };
}
