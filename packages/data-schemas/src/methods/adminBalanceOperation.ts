import { createHash, randomUUID } from 'node:crypto';
import type { FilterQuery, Model, Types, UpdateWithAggregationPipeline } from 'mongoose';
import type {
  AdminBalanceAdjustmentInput,
  AdminBalanceAdjustmentResult,
  IAdminBalanceOperation,
  IAdminBalanceOpMarker,
  AdminBalanceReceipt,
  IBalance,
} from '~/types';
import type { ITransaction } from '~/schema/transaction';
import { ADMIN_OPS_MARKER_LIMIT, ADMIN_OP_REPLAY_LIMIT } from '~/schema/adminBalanceOperation';
import logger from '~/config/winston';

/** Decision writes that match neither filter mean the balance moved in between; re-read and retry. */
const MAX_DECISION_ROUNDS = 5;

/**
 * Failed finalizations of a decided operation before it is settled without a confirmed ledger
 * row (`ledgerRecorded: false`, for manual reconciliation), so one broken operation cannot block
 * the user's later adjustments forever.
 */
export const MAX_SETTLE_ATTEMPTS = 3;

/** Context of the ledger rows this route writes; `add-balance` keeps `admin`. */
export const ADMIN_ADJUSTMENT_CONTEXT = 'admin-adjustment';

type Decision = 'applied' | 'rejected';
type Markers = Map<string, IAdminBalanceOpMarker>;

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
    transactionId: op.transactionId.toString(),
    ledgerRecorded: op.ledgerRecorded === true,
    rejectCode: op.rejectCode ?? null,
    createdAt: new Date(op.createdAt).toISOString(),
    decidedAt: op.decidedAt ? new Date(op.decidedAt).toISOString() : null,
  };
}

/**
 * The marker and the credit move in one single-document update, so standalone Mongo (no
 * replica set, no multi-document transaction) still decides each operation exactly once:
 * `'adminOps.id': {$ne}` lets only the first applying or rejecting write match.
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
      : {
          $cond: [
            { $isNumber: '$tokenCredits' },
            'INSUFFICIENT_BALANCE',
            'BALANCE_NOT_INITIALIZED',
          ],
        },
    delta: { $literal: op.deltaCredits },
    before: '$tokenCredits',
    after,
    tx: applied ? op.transactionId : null,
    at: '$$NOW',
  };
  const adminOps = {
    $slice: [
      { $concatArrays: [{ $ifNull: ['$adminOps', []] }, [marker]] },
      -ADMIN_OPS_MARKER_LIMIT,
    ],
  };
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
): AdminBalanceOperationMethods {
  const models = () => ({
    Balance: mongoose.models.Balance as Model<IBalance>,
    Operation: mongoose.models.AdminBalanceOperation as Model<IAdminBalanceOperation>,
    Transaction: mongoose.models.Transaction as Model<ITransaction>,
  });

  /** `null` when the balance document no longer exists. */
  async function readMarkers(balanceId: Types.ObjectId): Promise<Markers | null> {
    const { Balance } = models();
    const doc = await Balance.findOne({ _id: balanceId }).select('+adminOps').lean<IBalance>();
    if (!doc) {
      return null;
    }
    return new Map((doc.adminOps ?? []).map((marker) => [marker.id, marker]));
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
    return settled ?? (await Operation.findById(op._id).lean<IAdminBalanceOperation>()) ?? op;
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

  /**
   * Copies the marker into the operation. The ledger row uses the id generated before any write,
   * so a repeated finalization finds it already there (E11000) instead of writing a second one.
   * It is inserted directly: `createTransaction` would move the balance again.
   */
  async function finalize(
    op: IAdminBalanceOperation,
    marker: IAdminBalanceOpMarker,
  ): Promise<IAdminBalanceOperation> {
    const { Transaction } = models();
    const applied = marker.kind === 'applied';
    if (applied && !op.ledgerRecorded) {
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
    }
    return markSettled(op, settledFields(marker, applied));
  }

  /**
   * `finalize`, counting failures on the operation. At `MAX_SETTLE_ATTEMPTS` the operation is
   * settled from its marker without a confirmed ledger row, and the error is no longer raised.
   */
  async function finalizeOrSettle(
    op: IAdminBalanceOperation,
    marker: IAdminBalanceOpMarker,
  ): Promise<IAdminBalanceOperation> {
    try {
      return await finalize(op, marker);
    } catch (error) {
      const { Operation, Transaction } = models();
      const counted = await Operation.findOneAndUpdate(
        { _id: op._id, state: 'pending' },
        { $inc: { settleAttempts: 1 } },
        { new: true },
      ).lean<IAdminBalanceOperation>();
      if (!counted) {
        const current = await Operation.findById(op._id).lean<IAdminBalanceOperation>();
        if (current && current.state !== 'pending') {
          return current;
        }
      }
      const attempts = counted?.settleAttempts ?? 0;
      logger.error(
        `[adminBalanceOperation] finalize failed for ${op._id} (attempt ${attempts}/${MAX_SETTLE_ATTEMPTS})`,
        error,
      );
      if (!counted || attempts < MAX_SETTLE_ATTEMPTS) {
        throw Object.assign(new Error(`finalize failed for ${op._id}`), { attempts });
      }
      const ledgerFound =
        marker.kind === 'applied' &&
        (await Transaction.exists({ _id: op.transactionId }).catch(() => null)) != null;
      logger.error(
        `[adminBalanceOperation] ${op._id} settled as ${marker.kind} with ledgerRecorded:${ledgerFound} — reconcile by hand`,
      );
      return markSettled(counted, settledFields(marker, ledgerFound));
    }
  }

  /**
   * Finalizes the user's other pending operations that already have a marker, before a new
   * marker is pushed: `adminOps` is capped, and a marker sliced off before its operation is
   * finalized would leave that operation undecidable. A pending operation WITHOUT a marker never
   * blocks: it has nothing to evict, and only its own retry may decide it.
   */
  async function settlePendingOperations(
    current: IAdminBalanceOperation,
  ): Promise<{ ok: true } | { ok: false; blockingOperationId?: string; settleAttempts?: number }> {
    const { Operation } = models();
    let blocking: IAdminBalanceOperation | undefined;
    try {
      const pending = await Operation.find({
        user: current.user,
        state: 'pending',
        _id: { $ne: current._id },
      }).lean<IAdminBalanceOperation[]>();
      const markersByBalance = new Map<string, Markers | null>();
      for (const op of pending) {
        const key = op.balanceId.toString();
        if (!markersByBalance.has(key)) {
          markersByBalance.set(key, await readMarkers(op.balanceId));
        }
        const marker = markersByBalance.get(key)?.get(op._id);
        if (marker) {
          blocking = op;
          await finalizeOrSettle(op, marker);
          blocking = undefined;
        }
      }
      return { ok: true };
    } catch (error) {
      logger.error(
        `[adminBalanceOperation] pending operation ${blocking?._id ?? '(lookup)'} blocks new adjustments for user ${current.user}`,
        error,
      );
      return {
        ok: false,
        blockingOperationId: blocking?._id,
        settleAttempts: (error as { attempts?: number }).attempts,
      };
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
    const recorded = await recordReplay(existing, input);
    if (recorded.state !== 'pending') {
      return { ok: true, receipt: toReceipt(recorded), replayed: true };
    }
    return recorded;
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

    const sweep = await settlePendingOperations(op);
    if (!sweep.ok) {
      return {
        ok: false,
        code: 'PENDING_OPERATIONS_UNRESOLVED',
        blockingOperationId: sweep.blockingOperationId,
        settleAttempts: sweep.settleAttempts,
      };
    }

    const decision = await decide(op, randomUUID());
    if (decision.status === 'unknown') {
      return { ok: false, code: 'OUTCOME_UNKNOWN' };
    }
    if (decision.status === 'missing') {
      /** The targeted balance document is gone, so no marker can ever land for this operation:
       * rejecting it here is final, and matches the 409 a new request would get. */
      const rejected = await markSettled(op, {
        state: 'rejected',
        rejectCode: 'BALANCE_NOT_INITIALIZED',
        ledgerRecorded: false,
        decidedAt: new Date(),
      });
      return { ok: true, receipt: toReceipt(rejected), replayed: false };
    }
    try {
      const settled = await finalizeOrSettle(op, decision.marker);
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
