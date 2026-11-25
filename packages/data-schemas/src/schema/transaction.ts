import mongoose, { Schema, Document, Types } from 'mongoose';

// @ts-ignore
export interface ITransaction extends Document {
  user: Types.ObjectId;
  conversationId?: string;
  /**
   * `prompt`/`completion`: token charges (rawAmount = tokens, rate = $/1M).
   * `credits`: balance ADDED (auto-refill, manual top-up) — reports sum it as
   * "credits added" and refund tooling keys on it; NEVER use it for spend.
   * Rows from the balance-adjustments route carry `context: 'admin-adjustment'`
   * and may be negative (debits); reports split them out. `add-balance` keeps
   * `context: 'admin'` and counts as credits added.
   * `search`: fixed per-call charges for provider-hosted tools (web search) —
   * rawAmount/tokenValue in credits (1e6 = US$1), rate 1, debited. Kept out of
   * `credits` so spend and top-up reports stay opposite signs of each other.
   */
  tokenType: 'prompt' | 'completion' | 'credits' | 'search' | 'weekly-reset';
  weeklyReset?: {
    applied?: boolean;
    actor: string;
    reason: string;
    bar: string;
    windowStart: Date;
    operationId: string;
    resetsThisWeek?: number;
    pending?: boolean;
    claimedAt?: Date;
    at?: Date;
  };
  model?: string;
  context?: string;
  valueKey?: string;
  rate?: number;
  rawAmount?: number;
  tokenValue?: number;
  inputTokens?: number;
  writeTokens?: number;
  readTokens?: number;
  messageId?: string;
  /**
   * What the upstream provider charged for the LLM call, in US$ — OpenRouter's
   * `usage.cost` TOTAL (inference + add-ons), not credits. Set on ONE row per
   * call (the completion row, or the prompt row when there is no completion),
   * so summing it across rows never double-counts. Absent when the provider
   * reports no cost; margin reports must treat absence as unknown, not zero.
   */
  providerCost?: number;
  /** Provider tag that produced the call (e.g. `openrouter`). */
  providerName?: string;
  /** Provider-side generation id (OpenRouter `gen-…`), for reconciliation. */
  providerGenerationId?: string;
  createdAt?: Date;
  updatedAt?: Date;
  tenantId?: string;
}

const transactionSchema: Schema<ITransaction> = new Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      index: true,
      required: true,
    },
    conversationId: {
      type: String,
      ref: 'Conversation',
      index: true,
    },
    tokenType: {
      type: String,
      enum: ['prompt', 'completion', 'credits', 'search', 'weekly-reset'],
      required: true,
    },
    model: {
      type: String,
      index: true,
    },
    context: {
      type: String,
    },
    valueKey: {
      type: String,
    },
    rate: Number,
    rawAmount: Number,
    tokenValue: Number,
    weeklyReset: {
      type: new Schema(
        {
          applied: Boolean,
          actor: String,
          reason: String,
          bar: String,
          windowStart: Date,
          operationId: String,
          resetsThisWeek: Number,
          /** Set while the claiming request decides; the finalized row replaces the subdocument. */
          pending: Boolean,
          claimedAt: Date,
          /** When the reset happened; `createdAt` is immutable and keeps the claim's instant. */
          at: Date,
        },
        { _id: false },
      ),
      default: undefined,
      select: false,
    },
    inputTokens: { type: Number },
    writeTokens: { type: Number },
    readTokens: { type: Number },
    messageId: { type: String },
    providerCost: { type: Number },
    providerName: { type: String },
    providerGenerationId: { type: String },
    tenantId: {
      type: String,
      index: true,
    },
  },
  {
    timestamps: true,
  },
);

// Compound index for the balance/history query pattern: every page load
// fetches a user's latest transactions (find by user, sort by createdAt
// descending, limit 10). Without this, Mongo scans ALL the user's docs
// and sorts in memory — 35k+ docs for heavy users, 400+ ms per read.
// {user: 1, createdAt: -1} lets the index satisfy both filter and sort.
transactionSchema.index({ user: 1, createdAt: -1 });

export default transactionSchema;
