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
  tokenType: 'prompt' | 'completion' | 'credits' | 'search';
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
      enum: ['prompt', 'completion', 'credits', 'search'],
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
    inputTokens: { type: Number },
    writeTokens: { type: Number },
    readTokens: { type: Number },
    messageId: { type: String },
    tenantId: {
      type: String,
      index: true,
    },
  },
  {
    timestamps: true,
  },
);

export default transactionSchema;
