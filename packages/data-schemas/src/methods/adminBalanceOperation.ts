import { createHash, randomUUID } from 'node:crypto';
import type { FilterQuery, Model, Types, UpdateWithAggregationPipeline } from 'mongoose';
import type {
  AdminBalanceAdjustmentInput,
  AdminBalanceAdjustmentResult,
  RecordAuditEntryInput,
  IAdminBalanceOperation,
  IAdminBalanceOpMarker,
  AdminBalanceReceipt,
  IAuditLog,
  IBalance,
} from '~/types';
import type { ITransaction } from '~/schema/transaction';
import { ADMIN_OP_REPLAY_LIMIT } from '~/schema/adminBalanceOperation';
import logger from '~/config/winston';

/** Decision writes that match neither filter mean the balance moved in between; re-read and retry. */
const MAX_DECISION_ROUNDS = 5;

/**
 * Own ledger-write failures of a decided operation before it is closed as `applied` with
 * `ledgerRecorded: false`. That state is not terminal for the ledger: later POSTs of the same
 * user retry the row.
 */
export const MAX_SETTLE_ATTEMPTS = 3;

/** Concurrent failures of the same operation inside this window count as one attempt. */
export const SETTLE_ATTEMPT_WINDOW_MS = 5_000;

/**
 * Markers of FINALIZED operations older than this are pulled from the balance document. A
 * marker is never pulled right at finalization: a concurrent request for the same operation
 * that read it as `pending` would find the `$ne` guard open and apply it again. A pending
 * operation's marker is never pulled.
 */
export const MARKER_RETENTION_MS: number = 24 * 60 * 60 * 1000;

/** Context of the ledger rows this route writes; `add-balance` keeps `admin`. */
export const ADMIN_ADJUSTMENT_CONTEXT = 'admin-adjustment';

type Decision = 'applied' | 'rejected';
type Markers = Map<string, IAdminBalanceOpMarker>;

class LedgerWriteError extends Error {
  attempts = 0;
}

export interface AdminBalanceOperationDeps {
  recordAuditEntry?: (input: RecordAuditEntryInput) => Promise<IAuditLog | null>;
  settleAttemptWindowMs?: number;
  markerRetentionMs?: number;
}

export interface AdminBalanceOperationMethods {
  applyAdminBalanceAdjustment: (
    input: AdminBalanceAdjustmentInput,
  ) => Promise<AdminBalanceAdjustmentResult>;
  /** Pure read: never finalizes. A pending operation converges by repeating the POST. */
  getAdminBalanceAdjustment: (operationId: string) => Promise<AdminBalanceReceipt | null>;
}

/** Who asked is recorded, not compared: a retry from another caller is still the same request. */
export function adminBalanceRequestHash({
  userId,
  deltaCredits,
  reason,
}: Pick<AdminBalanceAdjustmentInput, 'userId' | 'deltaCredits' | 'reason'>): string {
  return createHash('sha256')
    .update(JSON.stringify({ userId, deltaCredits, reason }))
    .digest('hex');
}

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;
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
    })),
    balanceBefore: op.balanceBefore ?? null,
    balanceAfter: op.balanceAfter ?? null,
    transactionId: op.state === 'applied' ? op.transactionId.toString() : null,
    ledgerRecorded: op.ledgerRecorded === true,
    rejectCode: op.rejectCode ?? null,
    createdAt: new Date(op.createdAt).toISOString(),
    decidedAt: op.decidedAt ? new Date(op.decidedAt).toISOString() : null,
  };
}

/**
 * The marker and the credit move in one single-document update, so standalone Mongo (no
 * replica set, no multi-document transaction) still decides each operation exactly once:
 * `'adminOps.id': {$ne}` lets only the first applying or rejecting write match. The array is
 * never sliced (see `MARKER_RETENTION_MS`).
 */
function decisionUpdate(
  op: IAdminBalanceOperation,
  decision: Decision,
  nonce: string,
): UpdateWithAggregationPipeline {
  const applied = decision === 'applied';
  const after = applied ? { $add: ['$tokenCredits', op.deltaCredits] } : '$tokenCredits';
  const marker = {
    id: { $literal: op._id },
    nonce: { $literal: nonce },
    kind: decision,
    code: applied
      ? null
      : { $cond: [{ $isNumber: '$tokenCredits' }, 'INSUFFICIENT_BALANCE', 'BALANCE_INVALID'] },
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
 * Applying and rejecting filters are exact complements, so one of them always matches.
 * Main (0.8.7) has no reservations, so a debit is checked against `tokenCredits` alone. The
 * 0.8.8 merge brings `reservedCredits`: the union rule for `schema/balance.ts` in
 * CUSTOMIZATION_MAP.md asks to subtract it here at the same time.
 */
function decisionFilter(op: IAdminBalanceOperation, decision: Decision): FilterQuery<IBalance> {
  const base = { _id: op.balanceId, 'adminOps.id': { $ne: op._id } };
  const required = -op.deltaCredits;
  const isDebit = op.deltaCredits < 0;
  if (decision === 'applied') {
    return {
      ...base,
      tokenCredits: isDebit ? { $type: 'number', $gte: required } : { $type: 'number' },
    };
  }
  return {
    ...base,
    $or: [
      { tokenCredits: { $not: { $type: 'number' } } },
      ...(isDebit ? [{ tokenCredits: { $lt: required } }] : []),
    ],
  };
}

export function createAdminBalanceOperationMethods(
  mongoose: typeof import('mongoose'),
  deps: AdminBalanceOperationDeps = {},
): AdminBalanceOperationMethods {
  const settleAttemptWindowMs = deps.settleAttemptWindowMs ?? SETTLE_ATTEMPT_WINDOW_MS;
  const markerRetentionMs = deps.markerRetentionMs ?? MARKER_RETENTION_MS;
  const models = () => ({
    Balance: mongoose.models.Balance as Model<IBalance>,
    Operation: mongoose.models.AdminBalanceOperation as Model<IAdminBalanceOperation>,
    Transaction: mongoose.models.Transaction as Model<ITransaction>,
  });

  function markersOf(doc: IBalance | null): Markers | null {
    return doc ? new Map((doc.adminOps ?? []).map((marker) => [marker.id, marker])) : null;
  }

  /** `null` when the balance document no longer exists. */
  async function readMarkers(balanceId: Types.ObjectId): Promise<Markers | null> {
    const { Balance } = models();
    return markersOf(
      await Balance.findOne({ _id: balanceId }).select('+adminOps').lean<IBalance>(),
    );
  }

  async function writeDecision(
    op: IAdminBalanceOperation,
    decision: Decision,
    nonce: string,
  ): Promise<boolean> {
    const { Balance } = models();
    const result = await Balance.updateOne(
      decisionFilter(op, decision),
      decisionUpdate(op, decision, nonce),
    );
    return result.modifiedCount === 1;
  }

  /**
   * A write that throws may still have landed (lost acknowledgement), so it is never repeated
   * blindly: the marker is read back first, and a repeated write cannot double-apply because of
   * the `$ne` guard. A write we know we made is never repeated at all. The marker's nonce tells
   * whether this call made the decision or found one made by an earlier or concurrent request.
   */
  async function decide(
    op: IAdminBalanceOperation,
    nonce: string,
  ): Promise<
    | { status: 'decided'; marker: IAdminBalanceOpMarker; byThisCall: boolean }
    | { status: 'missing' }
    | { status: 'unknown' }
  > {
    for (let round = 0; round < MAX_DECISION_ROUNDS; round++) {
      let wrote = false;
      try {
        wrote =
          (await writeDecision(op, 'applied', nonce)) ||
          (await writeDecision(op, 'rejected', nonce));
      } catch (error) {
        logger.warn(`[adminBalanceOperation] decision write failed for ${op._id}`, error);
      }

      let markers: Markers | null;
      try {
        markers = await readMarkers(op.balanceId);
      } catch (error) {
        logger.error(`[adminBalanceOperation] marker read failed for ${op._id}`, error);
        return { status: 'unknown' };
      }
      const marker = markers?.get(op._id);
      if (marker) {
        return { status: 'decided', marker, byThisCall: marker.nonce === nonce };
      }
      if (wrote) {
        return { status: 'unknown' };
      }
      if (!markers) {
        return { status: 'missing' };
      }
    }
    return { status: 'unknown' };
  }

  async function audit(op: IAdminBalanceOperation): Promise<void> {
    if (!deps.recordAuditEntry) {
      return;
    }
    const applied = op.state === 'applied';
    const { requestedBy } = op;
    try {
      await deps.recordAuditEntry({
        action: 'balance.adjusted',
        outcome: applied ? 'success' : 'denied',
        severity: 'warning',
        actor: {
          type: 'user',
          id: requestedBy.id,
          name: requestedBy.name ?? requestedBy.email ?? requestedBy.id,
        },
        target: { type: 'user', id: op.user.toString(), name: op.userEmail ?? undefined },
        metadata: {
          operationId: op._id,
          state: op.state,
          deltaCredits: op.deltaCredits,
          balanceBefore: op.balanceBefore ?? null,
          balanceAfter: op.balanceAfter ?? null,
          rejectCode: op.rejectCode ?? null,
          transactionId: applied ? op.transactionId.toString() : null,
          ledgerRecorded: op.ledgerRecorded === true,
          onBehalfOf: op.onBehalfOf?.email ?? null,
          reason: op.reason,
        },
        tenantId: op.tenantId,
      });
    } catch (error) {
      logger.error(`[adminBalanceOperation] audit write failed for ${op._id}`, error);
    }
  }

  /**
   * Moves a pending operation to its final state. Only the call whose update matched writes the
   * audit entry, so each decision is audited once. When the result cannot be re-read, the state
   * is derived from the fields just written; a decided operation is never reported as pending.
   */
  async function markSettled(
    op: IAdminBalanceOperation,
    fields: Partial<IAdminBalanceOperation>,
  ): Promise<IAdminBalanceOperation> {
    const { Operation } = models();
    const settled = await Operation.findOneAndUpdate(
      { _id: op._id, state: 'pending' },
      { $set: fields },
      { new: true },
    ).lean<IAdminBalanceOperation>();
    if (settled) {
      await audit(settled);
      return settled;
    }
    try {
      const current = await Operation.findById(op._id).lean<IAdminBalanceOperation>();
      if (current && current.state !== 'pending') {
        return current;
      }
    } catch (error) {
      logger.warn(`[adminBalanceOperation] could not re-read ${op._id} after settling`, error);
    }
    return { ...op, ...fields };
  }

  function settledFields(
    marker: IAdminBalanceOpMarker,
    ledgerRecorded: boolean,
  ): Partial<IAdminBalanceOperation> {
    return {
      state: marker.kind,
      rejectCode: marker.code ?? null,
      balanceBefore: marker.before ?? null,
      balanceAfter: marker.after ?? null,
      ledgerRecorded,
      decidedAt: marker.at,
    };
  }

  /** The ledger row uses the id generated before any write, so E11000 means it is there. */
  async function writeLedger(op: IAdminBalanceOperation): Promise<void> {
    const { Transaction } = models();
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
        throw Object.assign(new LedgerWriteError(`ledger write failed for ${op._id}`), {
          cause: error,
        });
      }
    }
  }

  /**
   * Counts one own ledger failure, once per `settleAttemptWindowMs`. `null` when the operation
   * is no longer pending.
   */
  async function countLedgerFailure(op: IAdminBalanceOperation): Promise<number | null> {
    const { Operation } = models();
    const now = new Date();
    const counted = await Operation.findOneAndUpdate(
      {
        _id: op._id,
        state: 'pending',
        $or: [
          { lastLedgerFailureAt: null },
          { lastLedgerFailureAt: { $lte: new Date(now.getTime() - settleAttemptWindowMs) } },
        ],
      },
      { $inc: { settleAttempts: 1 }, $set: { lastLedgerFailureAt: now } },
      { new: true },
    ).lean<IAdminBalanceOperation>();
    if (counted) {
      return counted.settleAttempts ?? 0;
    }
    const current = await Operation.findById(op._id).lean<IAdminBalanceOperation>();
    return current?.state === 'pending' ? (current.settleAttempts ?? 0) : null;
  }

  /**
   * Copies the marker into the operation, writing the ledger row first. After
   * `MAX_SETTLE_ATTEMPTS` own ledger failures the operation is closed as `applied` with
   * `ledgerRecorded` reflecting whether the row exists; if that check itself fails, nothing is
   * closed and the next attempt tries again.
   */
  async function finalize(
    op: IAdminBalanceOperation,
    marker: IAdminBalanceOpMarker,
  ): Promise<IAdminBalanceOperation> {
    const applied = marker.kind === 'applied';
    if (!applied || op.ledgerRecorded) {
      return markSettled(op, settledFields(marker, applied && op.ledgerRecorded));
    }
    try {
      await writeLedger(op);
      return await markSettled(op, settledFields(marker, true));
    } catch (error) {
      if (!(error instanceof LedgerWriteError)) {
        throw error;
      }
      const attempts = await countLedgerFailure(op);
      if (attempts === null) {
        const { Operation } = models();
        const current = await Operation.findById(op._id).lean<IAdminBalanceOperation>();
        if (current) {
          return current;
        }
        throw error;
      }
      logger.error(
        `[adminBalanceOperation] ledger write failed for ${op._id} (attempt ${attempts}/${MAX_SETTLE_ATTEMPTS})`,
        error,
      );
      if (attempts < MAX_SETTLE_ATTEMPTS) {
        throw Object.assign(error, { attempts });
      }
      const { Transaction } = models();
      const exists = (await Transaction.exists({ _id: op.transactionId })) != null;
      return markSettled(op, settledFields(marker, exists));
    }
  }

  /** Retries the ledger row of an operation closed as applied without one. */
  async function retryLedger(op: IAdminBalanceOperation): Promise<IAdminBalanceOperation> {
    const { Operation } = models();
    await writeLedger(op);
    const updated = await Operation.findOneAndUpdate(
      { _id: op._id, state: 'applied' },
      { $set: { ledgerRecorded: true } },
      { new: true },
    ).lean<IAdminBalanceOperation>();
    return updated ?? op;
  }

  /**
   * Best effort, never blocks a new adjustment: finalizes the user's pending operations that
   * already have a marker, retries ledger rows of operations closed without one, and pulls
   * markers of finalized operations older than the retention window.
   */
  async function sweep(current: IAdminBalanceOperation): Promise<void> {
    const { Balance, Operation } = models();
    try {
      const [pending, unrecorded] = await Promise.all([
        Operation.find({
          user: current.user,
          state: 'pending',
          _id: { $ne: current._id },
        }).lean<IAdminBalanceOperation[]>(),
        Operation.find({
          user: current.user,
          state: 'applied',
          ledgerRecorded: false,
        }).lean<IAdminBalanceOperation[]>(),
      ]);
      const markersByBalance = new Map<string, Markers | null>();
      for (const op of pending) {
        const key = op.balanceId.toString();
        if (!markersByBalance.has(key)) {
          markersByBalance.set(key, await readMarkers(op.balanceId));
        }
        const marker = markersByBalance.get(key)?.get(op._id);
        if (marker) {
          await finalize(op, marker).catch((error) =>
            logger.warn(`[adminBalanceOperation] sweep could not finalize ${op._id}`, error),
          );
        }
      }
      for (const op of unrecorded) {
        await retryLedger(op).catch((error) =>
          logger.warn(`[adminBalanceOperation] sweep could not record ledger of ${op._id}`, error),
        );
      }
      const stillPending = await Operation.distinct('_id', {
        user: current.user,
        state: 'pending',
      });
      await Balance.updateOne(
        { _id: current.balanceId },
        {
          $pull: {
            adminOps: {
              at: { $lt: new Date(Date.now() - markerRetentionMs) },
              id: { $nin: stillPending },
            },
          },
        },
      );
    } catch (error) {
      logger.warn(`[adminBalanceOperation] sweep failed for user ${current.user}`, error);
    }
  }

  async function recordReplay(
    op: IAdminBalanceOperation,
    input: AdminBalanceAdjustmentInput,
  ): Promise<IAdminBalanceOperation> {
    const { Operation } = models();
    const replay = { requestedBy: input.requestedBy, onBehalfOf: input.onBehalfOf, at: new Date() };
    try {
      const updated = await Operation.findOneAndUpdate(
        { _id: op._id },
        { $push: { replays: { $each: [replay], $slice: -ADMIN_OP_REPLAY_LIMIT } } },
        { new: true },
      ).lean<IAdminBalanceOperation>();
      return updated ?? op;
    } catch (error) {
      logger.warn(`[adminBalanceOperation] could not record replay of ${op._id}`, error);
      return op;
    }
  }

  /** `undefined` when the operation is new; otherwise a result or the pending operation to resume. */
  async function resumeExisting(
    input: AdminBalanceAdjustmentInput,
    requestHash: string,
  ): Promise<AdminBalanceAdjustmentResult | IAdminBalanceOperation | undefined> {
    const { Operation } = models();
    const existing = await Operation.findById(input.operationId).lean<IAdminBalanceOperation>();
    if (!existing) {
      return undefined;
    }
    if (existing.requestHash !== requestHash) {
      return { ok: false, code: 'OPERATION_CONFLICT' };
    }
    let recorded = await recordReplay(existing, input);
    if (recorded.state === 'pending') {
      return recorded;
    }
    if (recorded.state === 'applied' && !recorded.ledgerRecorded) {
      recorded = await retryLedger(recorded).catch(() => recorded);
    }
    return { ok: true, receipt: toReceipt(recorded), replayed: true };
  }

  async function insertOperation(
    input: AdminBalanceAdjustmentInput,
    requestHash: string,
  ): Promise<AdminBalanceAdjustmentResult | IAdminBalanceOperation> {
    const { Balance, Operation } = models();
    const balances = await Balance.find({ user: input.userId })
      .select('_id')
      .limit(2)
      .lean<{ _id: Types.ObjectId }[]>();
    if (balances.length === 0) {
      return { ok: false, code: 'BALANCE_NOT_INITIALIZED' };
    }
    if (balances.length > 1) {
      return { ok: false, code: 'MULTIPLE_BALANCES' };
    }
    try {
      const created = await Operation.create({
        _id: input.operationId,
        user: input.userId,
        userEmail: input.userEmail,
        balanceId: balances[0]._id,
        deltaCredits: input.deltaCredits,
        reason: input.reason,
        requestedBy: input.requestedBy,
        onBehalfOf: input.onBehalfOf,
        requestHash,
        state: 'pending',
        transactionId: new mongoose.Types.ObjectId(),
        ledgerRecorded: false,
      });
      return created.toObject<IAdminBalanceOperation>();
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
      return (
        (await resumeExisting(input, requestHash)) ?? { ok: false, code: 'OPERATION_CONFLICT' }
      );
    }
  }

  /**
   * The targeted balance document is gone. A marker on another balance of the user still
   * decides the operation; otherwise no marker can ever land for it, and it is rejected for
   * good: `BALANCE_REPLACED` when the user has another balance, `BALANCE_REMOVED` when not.
   */
  async function resolveMissingBalance(
    op: IAdminBalanceOperation,
  ): Promise<{ settled: IAdminBalanceOperation; replayed: boolean }> {
    const { Balance } = models();
    const elsewhere = await Balance.findOne({ user: op.user, 'adminOps.id': op._id })
      .select('+adminOps')
      .lean<IBalance>();
    const marker = markersOf(elsewhere)?.get(op._id);
    if (marker) {
      return { settled: await finalize(op, marker), replayed: true };
    }
    const replaced = (await Balance.exists({ user: op.user })) != null;
    const settled = await markSettled(op, {
      state: 'rejected',
      rejectCode: replaced ? 'BALANCE_REPLACED' : 'BALANCE_REMOVED',
      ledgerRecorded: false,
      decidedAt: new Date(),
    });
    return { settled, replayed: false };
  }

  async function applyAdminBalanceAdjustment(
    input: AdminBalanceAdjustmentInput,
  ): Promise<AdminBalanceAdjustmentResult> {
    const requestHash = adminBalanceRequestHash(input);
    const found =
      (await resumeExisting(input, requestHash)) ?? (await insertOperation(input, requestHash));
    if ('ok' in found) {
      return found;
    }
    const op = found;
    await sweep(op);

    const decision = await decide(op, randomUUID());
    if (decision.status === 'unknown') {
      return { ok: false, code: 'OUTCOME_UNKNOWN' };
    }
    try {
      if (decision.status === 'missing') {
        const { settled, replayed } = await resolveMissingBalance(op);
        return { ok: true, receipt: toReceipt(settled), replayed };
      }
      const settled = await finalize(op, decision.marker);
      return { ok: true, receipt: toReceipt(settled), replayed: !decision.byThisCall };
    } catch (error) {
      logger.error(`[adminBalanceOperation] finalize failed for ${op._id}`, error);
      return { ok: false, code: 'OUTCOME_UNKNOWN' };
    }
  }

  async function getAdminBalanceAdjustment(
    operationId: string,
  ): Promise<AdminBalanceReceipt | null> {
    const { Operation } = models();
    const op = await Operation.findById(operationId).lean<IAdminBalanceOperation>();
    return op ? toReceipt(op) : null;
  }

  return { applyAdminBalanceAdjustment, getAdminBalanceAdjustment };
}
