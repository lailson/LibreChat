import { Schema } from 'mongoose';
import { REFILL_INTERVAL_UNITS } from 'librechat-data-provider';
import type * as t from '~/types';
import { adminOpMarkerSchema } from './adminBalanceOperation';

const weeklyLimitSchema = new Schema(
  {
    general: { type: Number, required: true, min: 0 },
    premium: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const weeklyResetSchema = new Schema<t.WeeklyReset>(
  {
    applied: Boolean,
    ledgerRecorded: Boolean,
    operationId: String,
    transactionId: Schema.Types.ObjectId,
    resetsThisWeek: Number,
    at: { type: Date, required: true },
    actor: { type: String, required: true },
    reason: { type: String, required: true },
    bar: { type: String, enum: ['general', 'premium', 'both'], required: true },
    windowStart: { type: Date, required: true },
  },
  { _id: false },
);

const weeklySchema = new Schema<t.WeeklyUsage>(
  {
    windowStart: { type: Date, required: true },
    used: { type: weeklyLimitSchema, required: true },
    reserved: { type: weeklyLimitSchema, required: true },
    resets: {
      type: [weeklyResetSchema],
      default: [],
    },
    barStarts: {
      type: new Schema({ general: { type: Date }, premium: { type: Date } }, { _id: false }),
      default: undefined,
    },
  },
  { _id: false },
);

/**
 * Fork: monthly allowance use, one entry per open window. The previous month stays while it
 * still holds reservations, so a request admitted before the turn settles in its own window.
 */
const allowanceWindowSchema = new Schema<t.AllowanceUsage>(
  {
    windowStart: { type: Date, required: true },
    used: { type: Number, required: true, min: 0 },
    reserved: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const balanceSchema: Schema<t.IBalance> = new Schema<t.IBalance>({
  user: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    index: true,
    required: true,
  },
  // 1000 tokenCredits = 1 mill ($0.001 USD)
  tokenCredits: {
    type: Number,
    default: 0,
  },
  pendingWeeklyResets: { type: [weeklyResetSchema], default: undefined, select: false },
  weeklyLimit: { type: weeklyLimitSchema, default: undefined },
  // Includes admin audit details; future balance responses must explicitly project public usage.
  weekly: { type: weeklySchema, default: undefined, select: false },
  /** Created lazily; a record without it has used none of any window. */
  allowance: { type: [allowanceWindowSchema], default: undefined, select: false },
  // Automatic refill settings
  autoRefillEnabled: {
    type: Boolean,
    default: false,
  },
  refillIntervalValue: {
    type: Number,
    default: 30,
  },
  refillIntervalUnit: {
    type: String,
    enum: REFILL_INTERVAL_UNITS,
    default: 'days',
  },
  lastRefill: {
    type: Date,
    default: Date.now,
  },
  // amount to add on each refill
  refillAmount: {
    type: Number,
    default: 0,
  },
  tenantId: {
    type: String,
    index: true,
  },
  /** Credits held by in-flight requests; released when each request settles, or pruned once expired */
  reservations: {
    type: [
      {
        _id: false,
        id: { type: String, required: true },
        amount: { type: Number, required: true },
        expiresAt: { type: Date, required: true },
        weekly: {
          type: new Schema(
            {
              bar: { type: String, enum: ['general', 'premium'], required: true },
              windowStart: { type: Date, required: true },
              amount: { type: Number, required: true, min: 0 },
            },
            { _id: false },
          ),
          default: undefined,
        },
        allowance: {
          type: new Schema(
            {
              windowStart: { type: Date, required: true },
              amount: { type: Number, required: true, min: 0 },
            },
            { _id: false },
          ),
          default: undefined,
        },
      },
    ],
    default: undefined,
    select: false,
  },
  reservedCredits: {
    type: Number,
    select: false,
  },
  pendingRefill: {
    type: {
      transactionId: { type: Schema.Types.ObjectId, required: true },
      rawAmount: { type: Number, required: true },
    },
    _id: false,
    default: undefined,
    select: false,
  },
  /** Fork: admin adjustment markers (see methods/adminBalanceOperation). Never served by /api/balance. */
  adminOps: { type: [adminOpMarkerSchema], select: false, default: undefined },
});

export default balanceSchema;
