import { Schema } from 'mongoose';
import type { IAdminBalanceOperation, IAdminBalanceOpMarker } from '~/types';

/** Embedded in `balance.adminOps`. See `IAdminBalanceOpMarker`. */
export const adminOpMarkerSchema: Schema<IAdminBalanceOpMarker> = new Schema<IAdminBalanceOpMarker>(
  {
    id: { type: String, required: true },
    nonce: { type: String, required: true },
    kind: { type: String, enum: ['applied', 'rejected'], required: true },
    code: { type: String },
    delta: { type: Number, required: true },
    before: { type: Number },
    after: { type: Number },
    reserved: { type: Number },
    available: { type: Number },
    tx: { type: Schema.Types.ObjectId },
    at: { type: Date, required: true },
  },
  { _id: false },
);

const actorSchema = new Schema(
  {
    id: { type: String },
    email: { type: String, required: true },
    name: { type: String },
  },
  { _id: false },
);

const principalSchema = new Schema(
  {
    id: { type: String, required: true },
    email: { type: String },
    name: { type: String },
  },
  { _id: false },
);

const replaySchema = new Schema(
  {
    requestedBy: { type: principalSchema, required: true },
    onBehalfOf: { type: actorSchema },
    at: { type: Date, required: true },
    lastAt: { type: Date, required: true },
    count: { type: Number, required: true, default: 1 },
  },
  { _id: false },
);

/** Replays kept per operation; the first request is `requestedBy` itself. */
export const ADMIN_OP_REPLAY_LIMIT = 20;

/**
 * One admin credit/debit request, keyed by the caller's `operationId`. No TTL: the collection
 * is the audit trail of manual balance adjustments.
 */
const adminBalanceOperationSchema: Schema<IAdminBalanceOperation> =
  new Schema<IAdminBalanceOperation>(
    {
      _id: { type: String, required: true },
      user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
      userEmail: { type: String },
      balanceId: { type: Schema.Types.ObjectId, required: true },
      deltaCredits: { type: Number, required: true },
      reason: { type: String, required: true },
      requestedBy: { type: principalSchema, required: true },
      onBehalfOf: { type: actorSchema },
      replayLog: { type: Map, of: replaySchema, default: undefined },
      requestHash: { type: String, required: true },
      state: {
        type: String,
        enum: ['pending', 'applied', 'rejected', 'void'],
        required: true,
        default: 'pending',
      },
      rejectCode: { type: String },
      voidReason: { type: String },
      balanceBefore: { type: Number },
      balanceAfter: { type: Number },
      balanceReserved: { type: Number },
      balanceAvailable: { type: Number },
      transactionId: { type: Schema.Types.ObjectId, required: true },
      ledgerDue: { type: Boolean, default: false },
      auditDue: { type: Boolean, default: false },
      pendingNextAt: { type: Date },
      pendingFailures: { type: Number, default: 0 },
      pendingDueSince: { type: Date },
      pendingLastError: { type: String },
      stuckSince: { type: Date },
      ledgerNextAt: { type: Date },
      ledgerFailures: { type: Number, default: 0 },
      ledgerDueSince: { type: Date },
      ledgerLastError: { type: String },
      auditNextAt: { type: Date },
      auditFailures: { type: Number, default: 0 },
      auditDueSince: { type: Date },
      auditLastError: { type: String },
      createdAt: { type: Date, default: Date.now },
      decidedAt: { type: Date },
      finalizedAt: { type: Date },
      tenantId: { type: String, index: true },
    },
    { versionKey: false },
  );

adminBalanceOperationSchema.index({ user: 1, createdAt: -1 });
/** A caller's applied operations by decision time, for reconciling its own audit trail. */
adminBalanceOperationSchema.index(
  { 'requestedBy.id': 1, decidedAt: 1 },
  { partialFilterExpression: { state: 'applied' } },
);
/**
 * The sweeper's three queues. Each has one index for selection (`*NextAt`) and one for the age
 * alert (`*DueSince`), so neither sorts in memory.
 */
for (const [flag, value, prefix] of [
  ['state', 'pending', 'pending'],
  ['ledgerDue', true, 'ledger'],
  ['auditDue', true, 'audit'],
] as const) {
  for (const suffix of ['NextAt', 'DueSince'] as const) {
    adminBalanceOperationSchema.index(
      { [flag]: 1, [`${prefix}${suffix}`]: 1 },
      { partialFilterExpression: { [flag]: value } },
    );
  }
}

/** Stuck operations, for `make status`. */
adminBalanceOperationSchema.index(
  { stuckSince: 1 },
  { name: 'stuckSince_exists_1', partialFilterExpression: { stuckSince: { $exists: true } } },
);

export default adminBalanceOperationSchema;
