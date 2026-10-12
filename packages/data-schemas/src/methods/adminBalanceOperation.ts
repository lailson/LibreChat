import { createHash } from 'node:crypto';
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
import { ADMIN_OPS_MARKER_LIMIT } from '~/schema/adminBalanceOperation';
import logger from '~/config/winston';

/** Decision writes that match neither filter mean the balance moved in between; re-read and retry. */
const MAX_DECISION_ROUNDS = 5;

/** `tokenCredits − reservedCredits`. Bases without reservations have no field, so it counts as 0. */
const AVAILABLE_EXPR = {
  $subtract: ['$tokenCredits', { $ifNull: ['$reservedCredits', 0] }],
};

type Decision = 'applied' | 'rejected';
type Markers = Map<string, IAdminBalanceOpMarker>;

export interface AdminBalanceOperationMethods {
  applyAdminBalanceAdjustment: (
    input: AdminBalanceAdjustmentInput,
  ) => Promise<AdminBalanceAdjustmentResult>;
  getAdminBalanceAdjustment: (operationId: string) => Promise<AdminBalanceReceipt | null>;
}

/** The actor is recorded, not compared: a retry from another operator is still the same request. */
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
  const { id, email, name } = op.actor;
  return {
    operationId: op._id,
    state: op.state,
    user: { id: op.user.toString(), email: op.userEmail ?? null },
    deltaCredits: op.deltaCredits,
    reason: op.reason,
    actor: { ...(id ? { id } : {}), email, ...(name ? { name } : {}) },
    balanceBefore: op.balanceBefore ?? null,
    balanceAfter: op.balanceAfter ?? null,
    available: op.available ?? null,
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
): UpdateWithAggregationPipeline {
  const applied = decision === 'applied';
  const after = applied ? { $add: ['$tokenCredits', op.deltaCredits] } : '$tokenCredits';
  const marker = {
    id: { $literal: op._id },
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
    available: AVAILABLE_EXPR,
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

/** Applying and rejecting filters are exact complements, so one of them always matches. */
function decisionFilter(op: IAdminBalanceOperation, decision: Decision): FilterQuery<IBalance> {
  const base = { _id: op.balanceId, 'adminOps.id': { $ne: op._id } };
  const required = -op.deltaCredits;
  if (decision === 'applied') {
    return {
      ...base,
      tokenCredits: { $type: 'number' },
      ...(op.deltaCredits < 0 ? { $expr: { $gte: [AVAILABLE_EXPR, required] } } : {}),
    };
  }
  return {
    ...base,
    $or: [
      { tokenCredits: { $not: { $type: 'number' } } },
      ...(op.deltaCredits < 0 ? [{ $expr: { $lt: [AVAILABLE_EXPR, required] } }] : []),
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

  async function writeDecision(op: IAdminBalanceOperation, decision: Decision): Promise<boolean> {
    const { Balance } = models();
    const result = await Balance.updateOne(
      decisionFilter(op, decision),
      decisionUpdate(op, decision),
    );
    return result.modifiedCount === 1;
  }

  /**
   * A write that throws may still have landed (lost acknowledgement), so it is never repeated
   * blindly: the marker is read back first, and a repeated write cannot double-apply because of
   * the `$ne` guard. A write we know we made is never repeated at all.
   */
  async function decide(
    op: IAdminBalanceOperation,
  ): Promise<
    | { status: 'decided'; marker: IAdminBalanceOpMarker; byThisCall: boolean }
    | { status: 'missing' }
    | { status: 'unknown' }
  > {
    for (let round = 0; round < MAX_DECISION_ROUNDS; round++) {
      let wrote = false;
      let failed = false;
      try {
        wrote = (await writeDecision(op, 'applied')) || (await writeDecision(op, 'rejected'));
      } catch (error) {
        failed = true;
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
        return { status: 'decided', marker, byThisCall: wrote || failed };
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

  /**
   * Copies the marker into the operation. The ledger row uses the id generated before any write,
   * so a repeated finalization finds it already there (E11000) instead of writing a second one.
   * It is inserted directly: `createTransaction` would move the balance again.
   */
  async function finalize(
    op: IAdminBalanceOperation,
    marker: IAdminBalanceOpMarker,
  ): Promise<IAdminBalanceOperation> {
    const { Operation, Transaction } = models();
    const applied = marker.kind === 'applied';
    if (applied && !op.ledgerRecorded) {
      try {
        await Transaction.create({
          _id: op.transactionId,
          user: op.user,
          tokenType: 'credits',
          context: 'admin',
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
    const settled = await Operation.findOneAndUpdate(
      { _id: op._id, state: 'pending' },
      {
        $set: {
          state: marker.kind,
          rejectCode: marker.code ?? null,
          balanceBefore: marker.before ?? null,
          balanceAfter: marker.after ?? null,
          available: marker.available ?? null,
          ledgerRecorded: applied,
          decidedAt: marker.at,
        },
      },
      { new: true },
    ).lean<IAdminBalanceOperation>();
    return settled ?? (await Operation.findById(op._id).lean<IAdminBalanceOperation>()) ?? op;
  }

  /**
   * Finalizes the user's other pending operations that already have a marker, before a new
   * marker is pushed: `adminOps` is capped, and a marker sliced off before its operation is
   * finalized would leave that operation undecidable.
   */
  async function settlePendingOperations(current: IAdminBalanceOperation): Promise<boolean> {
    const { Operation } = models();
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
          await finalize(op, marker);
        }
      }
      return true;
    } catch (error) {
      logger.error(`[adminBalanceOperation] could not settle pending operations`, error);
      return false;
    }
  }

  async function applyAdminBalanceAdjustment(
    input: AdminBalanceAdjustmentInput,
  ): Promise<AdminBalanceAdjustmentResult> {
    const { Balance, Operation } = models();
    const target = await Balance.findOne({ user: input.userId })
      .sort({ _id: 1 })
      .select('_id')
      .lean<{ _id: Types.ObjectId }>();
    if (!target) {
      return { ok: false, code: 'BALANCE_NOT_INITIALIZED' };
    }

    const requestHash = adminBalanceRequestHash(input);
    let op: IAdminBalanceOperation;
    try {
      const created = await Operation.create({
        _id: input.operationId,
        user: input.userId,
        userEmail: input.userEmail,
        balanceId: target._id,
        deltaCredits: input.deltaCredits,
        reason: input.reason,
        actor: input.actor,
        requestedBy: input.requestedBy,
        requestHash,
        state: 'pending',
        transactionId: new mongoose.Types.ObjectId(),
        ledgerRecorded: false,
      });
      op = created.toObject<IAdminBalanceOperation>();
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
      const existing = await Operation.findById(input.operationId).lean<IAdminBalanceOperation>();
      if (!existing || existing.requestHash !== requestHash) {
        return { ok: false, code: 'OPERATION_CONFLICT' };
      }
      if (existing.state !== 'pending') {
        return { ok: true, receipt: toReceipt(existing), replayed: true };
      }
      op = existing;
    }

    if (!(await settlePendingOperations(op))) {
      return { ok: false, code: 'PENDING_OPERATIONS_UNRESOLVED' };
    }

    const decision = await decide(op);
    if (decision.status === 'missing') {
      return { ok: false, code: 'BALANCE_NOT_INITIALIZED' };
    }
    if (decision.status === 'unknown') {
      return { ok: false, code: 'OUTCOME_UNKNOWN' };
    }
    try {
      const settled = await finalize(op, decision.marker);
      return { ok: true, receipt: toReceipt(settled), replayed: !decision.byThisCall };
    } catch (error) {
      logger.error(`[adminBalanceOperation] finalize failed for ${op._id}`, error);
      return { ok: false, code: 'OUTCOME_UNKNOWN' };
    }
  }

  /** Reads an operation and finalizes it when its marker already exists. */
  async function getAdminBalanceAdjustment(
    operationId: string,
  ): Promise<AdminBalanceReceipt | null> {
    const { Operation } = models();
    const op = await Operation.findById(operationId).lean<IAdminBalanceOperation>();
    if (!op) {
      return null;
    }
    if (op.state !== 'pending') {
      return toReceipt(op);
    }
    try {
      const marker = (await readMarkers(op.balanceId))?.get(op._id);
      if (marker) {
        return toReceipt(await finalize(op, marker));
      }
    } catch (error) {
      logger.warn(`[adminBalanceOperation] could not finalize ${op._id} on read`, error);
    }
    return toReceipt(op);
  }

  return { applyAdminBalanceAdjustment, getAdminBalanceAdjustment };
}
