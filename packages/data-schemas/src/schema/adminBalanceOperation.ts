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
      replays: { type: [replaySchema], default: undefined },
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
      transactionId: { type: Schema.Types.ObjectId, required: true },
      ledgerDue: { type: Boolean, default: false },
      auditDue: { type: Boolean, default: false },
      nextAttemptAt: { type: Date, required: true },
      sweepFailures: { type: Number, default: 0 },
      createdAt: { type: Date, default: Date.now },
      decidedAt: { type: Date },
      finalizedAt: { type: Date },
      tenantId: { type: String, index: true },
    },
    { versionKey: false },
  );

adminBalanceOperationSchema.index({ user: 1, createdAt: -1 });
/** The sweeper's three queues, each read in `nextAttemptAt` order. */
adminBalanceOperationSchema.index(
  { state: 1, nextAttemptAt: 1 },
  { partialFilterExpression: { state: 'pending' } },
);
adminBalanceOperationSchema.index(
  { ledgerDue: 1, nextAttemptAt: 1 },
  { partialFilterExpression: { ledgerDue: true } },
);
adminBalanceOperationSchema.index(
  { auditDue: 1, nextAttemptAt: 1 },
  { partialFilterExpression: { auditDue: true } },
);

export default adminBalanceOperationSchema;
