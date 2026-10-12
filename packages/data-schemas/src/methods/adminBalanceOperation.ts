import { createHash, randomUUID } from 'node:crypto';
import type { FilterQuery, Model, Types, UpdateWithAggregationPipeline } from 'mongoose';
import type {
  AdminBalanceAdjustmentResult,
  AdminBalanceAdjustmentInput,
  AdminBalanceAdjustmentGate,
  RecordAuditEntryOptions,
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
import logger from '~/config/winston';

/** Decision writes that match neither filter mean the balance moved in between; re-read and retry. */
const MAX_DECISION_ROUNDS = 5;

/**
 * Distinct requests whose ledger write failed for a decided operation before it is closed as
 * `applied` with `ledgerRecorded: false`. That state is not terminal for the ledger: later
 * requests of the same user retry the row.
 */
export const MAX_SETTLE_ATTEMPTS = 3;

/**
 * Markers of operations FINALIZED longer ago than this are pulled from the balance document.
 * Counted from finalization, not from the decision: an operation that stayed pending for days
 * keeps its marker until it is finalized and then for this long, so a request for it that read
 * `pending` before the finalization still finds the `$ne` guard closed.
 */
export const MARKER_RETENTION_MS: number = 24 * 60 * 60 * 1000;

/** Upper bound of each housekeeping task (finalize, ledger retry, audit retry) per request. */
export const MAINTENANCE_BATCH = 10;

/** Upper bound of marker ids pulled per request. */
const PRUNE_BATCH = 100;

/** Context of the ledger rows this route writes; `add-balance` keeps `admin`. */
export const ADMIN_ADJUSTMENT_CONTEXT = 'admin-adjustment';

/**
 * `tokenCredits` that can be adjusted: a number that is neither NaN nor infinite. Bounded by
 * ±`Number.MAX_VALUE` because NaN and ±Infinity fall outside it in Mongo's ordering, and
 * Mongoose refuses to cast `Infinity` in a filter.
 */
const FINITE = { $gte: -Number.MAX_VALUE, $lte: Number.MAX_VALUE };
const FINITE_EXPR = {
  $and: [
    { $isNumber: '$tokenCredits' },
    { $gte: ['$tokenCredits', -Number.MAX_VALUE] },
    { $lte: ['$tokenCredits', Number.MAX_VALUE] },
  ],
};

type Decision = 'applied' | 'rejected';
type Markers = Map<string, IAdminBalanceOpMarker>;

class LedgerWriteError extends Error {
  attempts = 0;
}

export interface AdminBalanceOperationDeps {
  recordAuditEntry?: (
    input: RecordAuditEntryInput,
    options?: RecordAuditEntryOptions,
  ) => Promise<IAuditLog | null>;
  markerRetentionMs?: number;
}

export interface AdminBalanceOperationMethods {
  applyAdminBalanceAdjustment: (
    input: AdminBalanceAdjustmentInput,
    gate: AdminBalanceAdjustmentGate,
  ) => Promise<AdminBalanceAdjustmentResult>;
  /** Pure read: never finalizes. A pending operation converges by repeating the POST. */
  getAdminBalanceAdjustment: (operationId: string) => Promise<AdminBalanceReceipt | null>;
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

/** A NaN or infinite balance is recorded as unknown (`null`): Mongoose cannot store it. */
function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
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
    code: applied ? null : { $cond: [FINITE_EXPR, 'INSUFFICIENT_BALANCE', 'BALANCE_INVALID'] },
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
 * Applying and rejecting filters are exact complements, so one of them always matches. A
 * missing, non-numeric, NaN or infinite `tokenCredits` is never applied (`BALANCE_INVALID`).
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
      tokenCredits: {
        $type: 'number',
        $gte: isDebit ? required : FINITE.$gte,
        $lte: FINITE.$lte,
      },
    };
  }
  return {
    ...base,
    $or: [
      { tokenCredits: { $not: { $type: 'number' } } },
      { $nor: [{ tokenCredits: FINITE }] },
      ...(isDebit ? [{ tokenCredits: { $lt: required } }] : []),
    ],
  };
}

export function createAdminBalanceOperationMethods(
  mongoose: typeof import('mongoose'),
  deps: AdminBalanceOperationDeps = {},
): AdminBalanceOperationMethods {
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

  async function writeAudit(input: RecordAuditEntryInput): Promise<void> {
    if (!deps.recordAuditEntry) {
      return;
    }
    const entry = await deps.recordAuditEntry(input, { failClosed: true });
    if (!entry) {
      throw new Error('audit entry was not written');
    }
  }

  function auditActor(op: IAdminBalanceOperation): RecordAuditEntryInput['actor'] {
    const { requestedBy } = op;
    return {
      type: 'user',
      id: requestedBy.id,
      name: requestedBy.name ?? requestedBy.email ?? requestedBy.id,
    };
  }

  /**
   * Writes the decision's audit entry once. The flag is claimed first, so concurrent paths
   * cannot write it twice, and released when the write fails, so a later request retries it.
   */
  async function auditDecision(op: IAdminBalanceOperation): Promise<IAdminBalanceOperation> {
    if (!deps.recordAuditEntry || op.state === 'pending' || op.auditRecorded) {
      return op;
    }
    const { Operation } = models();
    const claimed = await Operation.findOneAndUpdate(
      { _id: op._id, state: { $ne: 'pending' }, auditRecorded: { $ne: true } },
      { $set: { auditRecorded: true } },
      { new: true },
    ).lean<IAdminBalanceOperation>();
    if (!claimed) {
      return op;
    }
    const applied = claimed.state === 'applied';
    try {
      await writeAudit({
        action: 'balance.adjusted',
        outcome: applied ? 'success' : 'denied',
        severity: 'warning',
        actor: auditActor(claimed),
        target: { type: 'user', id: claimed.user.toString(), name: claimed.userEmail ?? undefined },
        metadata: {
          operationId: claimed._id,
          state: claimed.state,
          deltaCredits: claimed.deltaCredits,
          balanceBefore: claimed.balanceBefore ?? null,
          balanceAfter: claimed.balanceAfter ?? null,
          rejectCode: claimed.rejectCode ?? null,
          transactionId: applied ? claimed.transactionId.toString() : null,
          ledgerRecorded: claimed.ledgerRecorded === true,
          onBehalfOf: claimed.onBehalfOf?.email ?? null,
          reason: claimed.reason,
        },
        tenantId: claimed.tenantId,
      });
      return claimed;
    } catch (error) {
      logger.error(`[adminBalanceOperation] audit write failed for ${op._id}; will retry`, error);
      await Operation.updateOne({ _id: op._id }, { $set: { auditRecorded: false } }).catch(
        (releaseError) =>
          logger.error(
            `[adminBalanceOperation] could not release audit flag of ${op._id}`,
            releaseError,
          ),
      );
      return { ...claimed, auditRecorded: false };
    }
  }

  /**
   * Moves a pending operation to its final state, then audits it. When the result cannot be
   * re-read, the state is derived from the fields just written; a decided operation is never
   * reported as pending.
   */
  async function markSettled(
    op: IAdminBalanceOperation,
    fields: Partial<IAdminBalanceOperation>,
  ): Promise<IAdminBalanceOperation> {
    const { Operation } = models();
    const settled = await Operation.findOneAndUpdate(
      { _id: op._id, state: 'pending' },
      { $set: { ...fields, finalizedAt: new Date() } },
      { new: true },
    ).lean<IAdminBalanceOperation>();
    if (settled) {
      return auditDecision(settled);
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
      balanceBefore: finiteOrNull(marker.before),
      balanceAfter: finiteOrNull(marker.after),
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
   * Counts this request's ledger failure once, keyed by the request nonce. `null` when the
   * operation is no longer pending.
   */
  async function countLedgerFailure(
    op: IAdminBalanceOperation,
    nonce: string,
  ): Promise<number | null> {
    const { Operation } = models();
    const counted = await Operation.findOneAndUpdate(
      { _id: op._id, state: 'pending', settleAttemptNonces: { $ne: nonce } },
      { $addToSet: { settleAttemptNonces: nonce }, $inc: { settleAttempts: 1 } },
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
   * `MAX_SETTLE_ATTEMPTS` distinct failing requests the operation is closed as `applied` with
   * `ledgerRecorded` reflecting whether the row exists; if that check itself fails, nothing is
   * closed and the next request tries again.
   */
  async function finalize(
    op: IAdminBalanceOperation,
    marker: IAdminBalanceOpMarker,
    nonce: string,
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
      const attempts = await countLedgerFailure(op, nonce);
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

  /** Retries the ledger row of an operation closed as applied without one, and audits the fix. */
  async function retryLedger(op: IAdminBalanceOperation): Promise<IAdminBalanceOperation> {
    const { Operation } = models();
    try {
      await writeLedger(op);
    } catch (error) {
      logger.warn(`[adminBalanceOperation] ledger retry failed for ${op._id}`, error);
      return op;
    }
    const updated = await Operation.findOneAndUpdate(
      { _id: op._id, state: 'applied', ledgerRecorded: false },
      { $set: { ledgerRecorded: true } },
      { new: true },
    ).lean<IAdminBalanceOperation>();
    if (!updated) {
      return (await Operation.findById(op._id).lean<IAdminBalanceOperation>()) ?? op;
    }
    try {
      await writeAudit({
        action: 'balance.ledger_recorded',
        outcome: 'success',
        severity: 'warning',
        actor: { type: 'system', name: 'admin-balance-adjustments' },
        target: { type: 'user', id: updated.user.toString(), name: updated.userEmail ?? undefined },
        metadata: {
          operationId: updated._id,
          transactionId: updated.transactionId.toString(),
          deltaCredits: updated.deltaCredits,
        },
        tenantId: updated.tenantId,
      });
    } catch (error) {
      logger.error(`[adminBalanceOperation] audit of ledger fix failed for ${op._id}`, error);
    }
    return updated;
  }

  /**
   * Bounded housekeeping, run AFTER the request's own decision so it never sits in front of it:
   * finalizes the user's other pending operations that already have a marker, retries ledger
   * rows and audit entries left behind, and pulls markers of operations finalized longer ago
   * than the retention window. Never blocks or fails the request.
   */
  async function maintain(current: IAdminBalanceOperation, nonce: string): Promise<void> {
    const { Balance, Operation } = models();
    try {
      const [pending, unrecorded, unaudited] = await Promise.all([
        Operation.find({ user: current.user, state: 'pending', _id: { $ne: current._id } })
          .limit(MAINTENANCE_BATCH)
          .lean<IAdminBalanceOperation[]>(),
        Operation.find({ user: current.user, state: 'applied', ledgerRecorded: false })
          .limit(MAINTENANCE_BATCH)
          .lean<IAdminBalanceOperation[]>(),
        deps.recordAuditEntry
          ? Operation.find({
              user: current.user,
              state: { $ne: 'pending' },
              auditRecorded: { $ne: true },
            })
              .limit(MAINTENANCE_BATCH)
              .lean<IAdminBalanceOperation[]>()
          : Promise.resolve([]),
      ]);
      const markersByBalance = new Map<string, Markers | null>();
      for (const op of pending) {
        const key = op.balanceId.toString();
        if (!markersByBalance.has(key)) {
          markersByBalance.set(key, await readMarkers(op.balanceId));
        }
        const marker = markersByBalance.get(key)?.get(op._id);
        if (marker) {
          await finalize(op, marker, nonce).catch((error) =>
            logger.warn(`[adminBalanceOperation] could not finalize ${op._id}`, error),
          );
        }
      }
      for (const op of unrecorded) {
        await retryLedger(op);
      }
      for (const op of unaudited) {
        await auditDecision(op);
      }
      const expired = await Operation.find({
        user: current.user,
        state: { $ne: 'pending' },
        finalizedAt: { $lt: new Date(Date.now() - markerRetentionMs) },
        balanceId: current.balanceId,
      })
        .select('_id')
        .sort({ finalizedAt: 1 })
        .limit(PRUNE_BATCH)
        .lean<{ _id: string }[]>();
      if (expired.length > 0) {
        await Balance.updateOne(
          { _id: current.balanceId },
          { $pull: { adminOps: { id: { $in: expired.map((op) => op._id) } } } },
        );
      }
    } catch (error) {
      logger.warn(`[adminBalanceOperation] maintenance failed for user ${current.user}`, error);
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

  /**
   * The request names the operation's user when its `userId` is that user, or its e-mail
   * resolves to that user. When the e-mail no longer resolves (user deleted or renamed away),
   * the operation's e-mail snapshot is the last resort.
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

  async function insertOperation(
    input: AdminBalanceAdjustmentInput,
    user: { id: string; email?: string },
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
        ledgerRecorded: false,
      });
      return created.toObject<IAdminBalanceOperation>();
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
      return 'exists';
    }
  }

  /** State checks of a first decision: the deployment gate, then the user must exist. */
  async function gateFirstDecision(
    input: AdminBalanceAdjustmentInput,
    gate: AdminBalanceAdjustmentGate,
  ): Promise<AdminBalanceAdjustmentResult | { id: string; email?: string }> {
    const refused = await gate.checkFirstDecision();
    if (refused) {
      return { ok: false, code: refused };
    }
    const user = await gate.resolveUser(input.target);
    return user ?? { ok: false, code: 'USER_NOT_FOUND' };
  }

  /**
   * The targeted balance document is gone. A marker on another balance of the user still
   * decides the operation; otherwise no marker can ever land for it, and it is rejected for
   * good: `BALANCE_REPLACED` when the user has another balance, `BALANCE_REMOVED` when not.
   */
  async function resolveMissingBalance(
    op: IAdminBalanceOperation,
    nonce: string,
  ): Promise<{ settled: IAdminBalanceOperation; replayed: boolean }> {
    const { Balance } = models();
    const elsewhere = await Balance.findOne({ user: op.user, 'adminOps.id': op._id })
      .select('+adminOps')
      .lean<IBalance>();
    const marker = markersOf(elsewhere)?.get(op._id);
    if (marker) {
      return { settled: await finalize(op, marker, nonce), replayed: true };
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

  /** Decides a pending operation and finalizes it; housekeeping runs after. */
  async function decideAndFinalize(
    op: IAdminBalanceOperation,
    nonce: string,
  ): Promise<AdminBalanceAdjustmentResult> {
    const decision = await decide(op, nonce);
    if (decision.status === 'unknown') {
      return { ok: false, code: 'OUTCOME_UNKNOWN' };
    }
    try {
      if (decision.status === 'missing') {
        const { settled, replayed } = await resolveMissingBalance(op, nonce);
        return { ok: true, receipt: toReceipt(settled), replayed };
      }
      const settled = await finalize(op, decision.marker, nonce);
      return { ok: true, receipt: toReceipt(settled), replayed: !decision.byThisCall };
    } catch (error) {
      logger.error(`[adminBalanceOperation] finalize failed for ${op._id}`, error);
      return { ok: false, code: 'OUTCOME_UNKNOWN' };
    }
  }

  /**
   * An existing operation answers from itself when it already has a decision (final, or a
   * marker on its balance). A pending operation without a marker has never been decided, so it
   * passes the same state checks as a new one before its first decision.
   */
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
    let op = await recordReplay(existing, input);
    if (op.state !== 'pending') {
      op = await auditDecision(op);
      if (op.state === 'applied' && !op.ledgerRecorded) {
        op = await retryLedger(op);
      }
      return { ok: true, receipt: toReceipt(op), replayed: true };
    }
    const markers = await readMarkers(op.balanceId);
    const marker = markers?.get(op._id);
    if (marker) {
      try {
        const settled = await finalize(op, marker, nonce);
        return { ok: true, receipt: toReceipt(settled), replayed: true };
      } catch (error) {
        logger.error(`[adminBalanceOperation] finalize failed for ${op._id}`, error);
        return { ok: false, code: 'OUTCOME_UNKNOWN' };
      }
    }
    const gated = await gateFirstDecision(input, gate);
    if ('ok' in gated) {
      return gated;
    }
    const result = await decideAndFinalize(op, nonce);
    await maintain(op, nonce);
    return result;
  }

  /**
   * One read of the operation decides between an existing one (replay or convergence) and a new
   * one (gate, insert, decide).
   */
  async function applyAdminBalanceAdjustment(
    input: AdminBalanceAdjustmentInput,
    gate: AdminBalanceAdjustmentGate,
  ): Promise<AdminBalanceAdjustmentResult> {
    const { Operation } = models();
    const nonce = randomUUID();
    const existing = await Operation.findById(input.operationId).lean<IAdminBalanceOperation>();
    if (existing) {
      return continueExisting(existing, input, gate, nonce);
    }

    const gated = await gateFirstDecision(input, gate);
    if ('ok' in gated) {
      return gated;
    }
    const inserted = await insertOperation(input, gated);
    if (inserted === 'exists') {
      const raced = await Operation.findById(input.operationId).lean<IAdminBalanceOperation>();
      return raced
        ? continueExisting(raced, input, gate, nonce)
        : { ok: false, code: 'OPERATION_CONFLICT' };
    }
    if ('ok' in inserted) {
      return inserted;
    }
    const result = await decideAndFinalize(inserted, nonce);
    await maintain(inserted, nonce);
    return result;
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
