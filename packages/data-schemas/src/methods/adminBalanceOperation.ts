import { createHash, randomUUID } from 'node:crypto';
import type { FilterQuery, Model, Query, Types, UpdateWithAggregationPipeline } from 'mongoose';
import type {
  AdminBalanceAdjustmentResult,
  AdminBalanceAdjustmentInput,
  AdminBalanceAdjustmentGate,
  AdminBalanceSweepQueueReport,
  RecordAuditEntryOptions,
  AdminBalanceSweepReport,
  RecordAuditEntryInput,
  IAdminBalanceOperation,
  IAdminBalanceOpMarker,
  AdminBalanceReceipt,
  AdminBalanceTarget,
  IAuditLog,
  IBalance,
} from '~/types';
import type { ITransaction } from '~/schema/transaction';
import { ADMIN_OP_REPLAY_LIMIT } from '~/schema/adminBalanceOperation';
import { tenantStorage } from '~/config/tenantContext';
import logger from '~/config/winston';

/**
 * Design and invariants (I1–I7): docs/admin-balance-operation-design.md. Everything here uses
 * single-document atomic writes: production Mongo is standalone, without transactions.
 */

/** Read → decide rounds before answering OUTCOME_UNKNOWN; the sweeper continues from there. */
const MAX_DECISION_ROUNDS = 3;

/**
 * Decision markers a balance may hold (I6). A code constant, never configuration: two processes
 * with different caps would disagree on the last slot (one rejects with MARKER_LIMIT while the
 * other applies). It changes only by release, and only upward.
 */
export const MARKER_CAP = 1000;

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

type Decision = 'applied' | 'rejected';

export interface AdminBalanceOperationDeps {
  recordAuditEntry?: (
    input: RecordAuditEntryInput,
    options?: RecordAuditEntryOptions,
  ) => Promise<IAuditLog | null>;
  /** Injectable clock for deterministic tests; defaults to the system clock. */
  clock?: () => Date;
}

export interface AdminBalanceOperationMethods {
  applyAdminBalanceAdjustment: (
    input: AdminBalanceAdjustmentInput,
    gate: AdminBalanceAdjustmentGate,
  ) => Promise<AdminBalanceAdjustmentResult>;
  /** Pure read: never finalizes. */
  getAdminBalanceAdjustment: (operationId: string) => Promise<AdminBalanceReceipt | null>;
  /** One sweeper tick; run it in system context. */
  sweepAdminBalanceOperations: (options?: {
    now?: Date;
    batch?: number;
  }) => Promise<AdminBalanceSweepReport>;
  /** The selection and age queries of one queue, for index checks. */
  sweepQueries: (
    name: 'pending' | 'ledger' | 'audit',
    now: Date,
  ) => {
    selection: Query<IAdminBalanceOperation[], IAdminBalanceOperation>;
    oldest: Query<IAdminBalanceOperation | null, IAdminBalanceOperation>;
  };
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

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;
}

/** A balance outside the safe domain is recorded as unknown (`null`): Mongoose cannot store NaN. */
function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function toReceipt(op: IAdminBalanceOperation): AdminBalanceReceipt {
  return {
    operationId: op._id,
    state: op.state,
    user: { id: op.user.toString(), email: op.userEmail ?? null },
    deltaCredits: op.deltaCredits,
    reason: op.reason,
    requestedBy: op.requestedBy,
    onBehalfOf: op.onBehalfOf ?? null,
    replays: (op.replays ?? []).map((replay) => ({
      requestedBy: replay.requestedBy,
      onBehalfOf: replay.onBehalfOf ?? null,
      at: new Date(replay.at).toISOString(),
      lastAt: new Date(replay.lastAt ?? replay.at).toISOString(),
      count: replay.count ?? 1,
    })),
    balanceBefore: op.balanceBefore ?? null,
    balanceAfter: op.balanceAfter ?? null,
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

/**
 * T1: the marker and the credit move in one single-document update (I1). The marker is never
 * removed, so after the first decision no later decision write for this id can match.
 */
function decisionUpdate(
  op: IAdminBalanceOperation,
  decision: Decision,
  nonce: string,
): UpdateWithAggregationPipeline {
  const applied = decision === 'applied';
  const bound = domainBound(op.deltaCredits);
  const inDomain = {
    $and: [
      { $isNumber: '$tokenCredits' },
      { $gte: ['$tokenCredits', -bound] },
      { $lte: ['$tokenCredits', bound] },
    ],
  };
  const after = applied ? { $add: ['$tokenCredits', op.deltaCredits] } : '$tokenCredits';
  const marker = {
    id: { $literal: op._id },
    nonce: { $literal: nonce },
    kind: decision,
    code: applied ? null : { $cond: [inDomain, 'INSUFFICIENT_BALANCE', 'BALANCE_INVALID'] },
    delta: { $literal: op.deltaCredits },
    before: '$tokenCredits',
    after,
    tx: applied ? op.transactionId : null,
    at: '$$NOW',
  };
  const adminOps = { $concatArrays: [{ $ifNull: ['$adminOps', []] }, [marker]] };
  return [{ $set: applied ? { tokenCredits: after, adminOps } : { adminOps } }];
}

/**
 * `F_apply` and `F_reject` are exact complements on a balance that has no marker for this id
 * and room under the cap: every `tokenCredits` value matches exactly one of them.
 * Main (0.8.7) has no reservations; the 0.8.8 merge must subtract `reservedCredits` here
 * (union rule for `schema/balance.ts` in CUSTOMIZATION_MAP.md).
 */
export function decisionFilter(
  op: Pick<IAdminBalanceOperation, '_id' | 'balanceId' | 'deltaCredits'>,
  decision: Decision,
  markerCap: number,
): FilterQuery<IBalance> {
  const base = {
    _id: op.balanceId,
    'adminOps.id': { $ne: op._id },
    [`adminOps.${markerCap - 1}`]: { $exists: false },
  };
  const bound = domainBound(op.deltaCredits);
  const isDebit = op.deltaCredits < 0;
  if (decision === 'applied') {
    return {
      ...base,
      tokenCredits: {
        $type: 'number',
        $gte: isDebit ? Math.max(-op.deltaCredits, -bound) : -bound,
        $lte: bound,
      },
    };
  }
  return {
    ...base,
    $or: [
      { tokenCredits: { $not: { $type: 'number' } } },
      { $nor: [{ tokenCredits: { $gte: -bound, $lte: bound } }] },
      ...(isDebit ? [{ tokenCredits: { $lt: -op.deltaCredits } }] : []),
    ],
  };
}

export function createAdminBalanceOperationMethods(
  mongoose: typeof import('mongoose'),
  deps: AdminBalanceOperationDeps = {},
): AdminBalanceOperationMethods {
  const markerCap = MARKER_CAP;
  const clock = deps.clock ?? (() => new Date());
  const models = () => ({
    Balance: mongoose.models.Balance as Model<IBalance>,
    Operation: mongoose.models.AdminBalanceOperation as Model<IAdminBalanceOperation>,
    Transaction: mongoose.models.Transaction as Model<ITransaction>,
  });

  async function writeDecision(
    op: IAdminBalanceOperation,
    decision: Decision,
    nonce: string,
  ): Promise<boolean> {
    const { Balance } = models();
    const result = await Balance.updateOne(
      decisionFilter(op, decision, markerCap),
      decisionUpdate(op, decision, nonce),
    );
    return result.modifiedCount === 1;
  }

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
    const { op: settled } = await leavePending(op, {
      state: marker.kind,
      rejectCode: marker.code ?? null,
      balanceBefore: finiteOrNull(marker.before),
      balanceAfter: finiteOrNull(marker.after),
      decidedAt: marker.at,
      ledgerDue: marker.kind === 'applied',
    });
    return settled;
  }

  /**
   * Convergence of one pending operation (design §a): read the balance, then void (T3),
   * finalize from the marker (T2), reject at the cap (T1c) or write a decision (T1). A write
   * that throws is never repeated blindly: the next round re-reads the marker first.
   */
  async function converge(
    op: IAdminBalanceOperation,
    nonce: string,
  ): Promise<{ op: IAdminBalanceOperation; byThisCall: boolean } | null> {
    const { Balance } = models();
    for (let round = 0; round < MAX_DECISION_ROUNDS; round++) {
      const balance = await Balance.findOne({ _id: op.balanceId })
        .select('+adminOps')
        .lean<IBalance>();
      if (!balance) {
        const voided = await leavePending(op, { state: 'void', voidReason: 'BALANCE_DELETED' });
        return { op: voided.op, byThisCall: voided.won };
      }
      const markers = balance.adminOps ?? [];
      const marker = markers.find((entry) => entry.id === op._id);
      if (marker) {
        const settled = await finalizeFromMarker(op, marker);
        return { op: settled, byThisCall: marker.nonce === nonce };
      }
      if (markers.length >= markerCap) {
        const rejected = await leavePending(op, {
          state: 'rejected',
          rejectCode: 'MARKER_LIMIT',
          decidedAt: clock(),
        });
        return { op: rejected.op, byThisCall: rejected.won };
      }
      try {
        if (!(await writeDecision(op, 'applied', nonce))) {
          await writeDecision(op, 'rejected', nonce);
        }
      } catch (error) {
        logger.warn(`[adminBalanceOperation] decision write failed for ${op._id}`, error);
      }
    }
    return null;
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
      { $set: { ledgerDue: false, ledgerFailures: 0 } },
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
            rejectCode: op.rejectCode ?? null,
            voidReason: op.voidReason ?? null,
            transactionId: applied ? op.transactionId.toString() : null,
            onBehalfOf: op.onBehalfOf?.email ?? null,
            reason: op.reason,
          },
          idempotencyKey: `${op._id}:decided`,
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
      { $set: { auditDue: false, auditFailures: 0 } },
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
   * Identical retries (same caller, same origin) bump one entry's `count` and `lastAt` instead of
   * pushing the history; a different caller or origin is a new entry (last 20 kept).
   */
  async function recordReplay(
    op: IAdminBalanceOperation,
    input: AdminBalanceAdjustmentInput,
  ): Promise<IAdminBalanceOperation> {
    const { Operation } = models();
    const now = clock();
    const origin = input.onBehalfOf?.email ?? null;
    try {
      const bumped = await Operation.findOneAndUpdate(
        {
          _id: op._id,
          replays: {
            $elemMatch: { 'requestedBy.id': input.requestedBy.id, 'onBehalfOf.email': origin },
          },
        },
        { $inc: { 'replays.$.count': 1 }, $set: { 'replays.$.lastAt': now } },
        { new: true },
      ).lean<IAdminBalanceOperation>();
      if (bumped) {
        return bumped;
      }
      const replay = {
        requestedBy: input.requestedBy,
        onBehalfOf: input.onBehalfOf,
        at: now,
        lastAt: now,
        count: 1,
      };
      const pushed = await Operation.findOneAndUpdate(
        { _id: op._id },
        { $push: { replays: { $each: [replay], $slice: -ADMIN_OP_REPLAY_LIMIT } } },
        { new: true },
      ).lean<IAdminBalanceOperation>();
      return pushed ?? op;
    } catch (error) {
      logger.warn(`[adminBalanceOperation] could not record replay of ${op._id}`, error);
      return op;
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
      converged = await converge(op, nonce);
    } catch (error) {
      logger.error(`[adminBalanceOperation] convergence failed for ${op._id}`, error);
      converged = null;
    }
    if (!converged) {
      return { ok: false as const, code: 'OUTCOME_UNKNOWN' as const };
    }
    const done = await completeOutbox(converged.op);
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
    progress.mayHaveWritten = true;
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
      return created.toObject<IAdminBalanceOperation>();
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
      return 'exists';
    }
  }

  /** One read of the operation: existing (answers from itself) or new (gate, insert, decide). */
  /**
   * One read of the operation: existing (answers from itself) or new (gate, insert, decide).
   * An unexpected failure before this request could have written anything is
   * SERVICE_UNAVAILABLE ("nothing recorded, repeat"); from the insert on it is OUTCOME_UNKNOWN
   * ("recorded or maybe recorded, not decided"). Both are safe to repeat with the same id.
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

  /** Each operation is read and written inside its own tenant, balance read included. */
  function inTenant<T>(op: IAdminBalanceOperation, task: () => Promise<T>): Promise<T> {
    return op.tenantId ? tenantStorage.run({ tenantId: op.tenantId }, async () => task()) : task();
  }

  interface SweepQueue {
    name: 'pending' | 'ledger' | 'audit';
    /** The field of the queue's partial indexes (`state`, `ledgerDue` or `auditDue`). */
    flag: 'state' | 'ledgerDue' | 'auditDue';
    filter: FilterQuery<IAdminBalanceOperation>;
    work: (op: IAdminBalanceOperation) => Promise<boolean>;
  }

  /**
   * The selection and age queries of a queue, pinned to its partial indexes with `hint`: two
   * indexes share the queue's prefix, and the planner must never pick one that sorts in memory.
   */
  function queueQueries(queue: SweepQueue, now: Date) {
    const { Operation } = models();
    const { nextAt, dueSince } = fieldsOf(queue.name);
    return {
      selection: Operation.find({ ...queue.filter, [nextAt]: { $lte: now } })
        .sort({ [nextAt]: 1 })
        .hint({ [queue.flag]: 1, [nextAt]: 1 }),
      oldest: Operation.findOne({ ...queue.filter, [dueSince]: { $ne: null } })
        .sort({ [dueSince]: 1 })
        .hint({ [queue.flag]: 1, [dueSince]: 1 }),
    };
  }

  /** Per-queue scheduling fields, e.g. `ledgerNextAt`, `ledgerFailures`, `ledgerDueSince`. */
  function fieldsOf(name: SweepQueue['name']) {
    return {
      nextAt: `${name}NextAt` as const,
      failures: `${name}Failures` as const,
      dueSince: `${name}DueSince` as const,
    };
  }

  /** The delay counts from the moment of the failure, not from the start of the tick. */
  async function backOff(op: IAdminBalanceOperation, queue: SweepQueue): Promise<void> {
    const { Operation } = models();
    const { nextAt, failures } = fieldsOf(queue.name);
    const count = (op[failures] ?? 0) + 1;
    const delay = Math.min(SWEEP_BACKOFF_BASE_MS * 2 ** (count - 1), SWEEP_BACKOFF_MAX_MS);
    await Operation.updateOne(
      { _id: op._id, ...queue.filter },
      { $set: { [nextAt]: new Date(clock().getTime() + delay) }, $inc: { [failures]: 1 } },
    ).catch((error) => logger.error(`[adminBalanceOperation] could not back off ${op._id}`, error));
  }

  /**
   * One queue: due items in `*NextAt` order (indexed), each in its tenant. A failing item backs
   * off on its own queue's fields and never blocks the others. The age alert reads the oldest
   * `*DueSince` through its own index.
   */
  async function sweepQueue(
    queue: SweepQueue,
    now: Date,
    batch: number,
  ): Promise<AdminBalanceSweepQueueReport> {
    const { dueSince } = fieldsOf(queue.name);
    const queries = queueQueries(queue, now);
    const due = await queries.selection.limit(batch).lean<IAdminBalanceOperation[]>();
    let failed = 0;
    for (const op of due) {
      let done = false;
      try {
        done = await inTenant(op, () => queue.work(op));
      } catch (error) {
        logger.warn(`[adminBalanceOperation] sweep ${queue.name} failed for ${op._id}`, error);
      }
      if (!done) {
        failed++;
        await inTenant(op, () => backOff(op, queue));
      }
    }
    const oldest = await queries.oldest.select(dueSince).lean<Partial<IAdminBalanceOperation>>();
    const since = oldest?.[dueSince];
    const oldestAgeMs = since ? now.getTime() - new Date(since).getTime() : null;
    if (oldestAgeMs != null && oldestAgeMs > SWEEP_GRACE_MS * 2) {
      logger.warn(
        `[adminBalanceOperation] ${queue.name} queue: oldest item is ${Math.round(oldestAgeMs / 1000)}s old`,
      );
    }
    return { processed: due.length, failed, oldestAgeMs };
  }

  /** Exposed for the index test: the queries the sweeper runs for a queue. */
  function sweepQueries(name: SweepQueue['name'], now: Date) {
    const queue = queues().find((candidate) => candidate.name === name) as SweepQueue;
    return queueQueries(queue, now);
  }

  function queues(): SweepQueue[] {
    const nonce = `sweep:${randomUUID()}`;
    return [
      {
        name: 'pending',
        flag: 'state',
        filter: { state: 'pending' },
        work: async (op) => {
          const converged = await converge(op, nonce);
          if (converged) {
            await completeOutbox(converged.op);
          }
          return converged != null;
        },
      },
      {
        name: 'ledger',
        flag: 'ledgerDue',
        filter: { ledgerDue: true },
        work: async (op) => {
          await recordLedger(op);
          return true;
        },
      },
      {
        name: 'audit',
        flag: 'auditDue',
        filter: { auditDue: true },
        work: async (op) => {
          await recordAudit(op);
          return true;
        },
      },
    ];
  }

  async function sweepAdminBalanceOperations(
    options: { now?: Date; batch?: number } = {},
  ): Promise<AdminBalanceSweepReport> {
    const now = options.now ?? clock();
    const batch = options.batch ?? SWEEP_BATCH;
    const [pendingQueue, ledgerQueue, auditQueue] = queues();
    const pending = await sweepQueue(pendingQueue, now, batch);
    const ledger = await sweepQueue(ledgerQueue, now, batch);
    const audit = await sweepQueue(auditQueue, now, batch);
    return { pending, ledger, audit };
  }

  return {
    applyAdminBalanceAdjustment,
    getAdminBalanceAdjustment,
    sweepAdminBalanceOperations,
    sweepQueries,
  };
}
