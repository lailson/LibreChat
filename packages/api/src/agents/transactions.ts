import { CANCEL_RATE } from '@librechat/data-schemas';
import { resolveWeeklyPolicy } from 'librechat-data-provider';
import type {
  TransactionData,
  BalanceConfig,
  WeeklyCharge,
  WeeklyDebit,
} from '@librechat/data-schemas';
import type { TTransactionsConfig } from 'librechat-data-provider';
import type { EndpointTokenConfig } from '~/types/tokens';

type TokenType = 'prompt' | 'completion';

interface GetMultiplierParams {
  valueKey?: string;
  tokenType?: TokenType;
  model?: string;
  endpointTokenConfig?: EndpointTokenConfig;
  inputTokenCount?: number;
}

interface GetCacheMultiplierParams {
  cacheType: 'write' | 'read';
  model?: string;
  endpointTokenConfig?: EndpointTokenConfig;
  inputTokenCount?: number;
}

export interface PricingFns {
  getMultiplier: (params: GetMultiplierParams) => number;
  getCacheMultiplier: (params: GetCacheMultiplierParams) => number | null;
  /** The table key a model prices under, `undefined` when it has none and
   *  `getMultiplier` falls back to the default rate. Billing never needs it; the
   *  cost event does, to keep that fallback from passing as a list price. */
  getValueKey?: (model: string, endpoint?: string) => string | undefined;
}

interface BaseTxData {
  user: string;
  model?: string;
  context: string;
  messageId?: string;
  conversationId: string;
  endpointTokenConfig?: EndpointTokenConfig;
  balance?: BalanceConfig | null;
  weekly?: WeeklyCharge;
  transactions?: Partial<TTransactionsConfig>;
}

interface StandardTxData extends BaseTxData {
  tokenType: TokenType;
  rawAmount: number;
  inputTokenCount?: number;
  valueKey?: string;
}

interface StructuredTxData extends BaseTxData {
  tokenType: TokenType;
  inputTokens?: number;
  writeTokens?: number;
  readTokens?: number;
  inputTokenCount?: number;
  rawAmount?: number;
}

export interface PreparedEntry {
  doc: TransactionData;
  tokenValue: number;
  balance?: BalanceConfig | null;
  weekly?: WeeklyCharge;
}

export interface TokenUsage {
  promptTokens?: number;
  completionTokens?: number;
}

export interface StructuredPromptTokens {
  input?: number;
  write?: number;
  read?: number;
}

export interface StructuredTokenUsage {
  promptTokens?: StructuredPromptTokens;
  completionTokens?: number;
}

export interface TxMetadata {
  user: string;
  model?: string;
  context: string;
  messageId?: string;
  conversationId: string;
  balance?: BalanceConfig | null;
  weekly?: WeeklyCharge;
  transactions?: Partial<TTransactionsConfig>;
  endpointTokenConfig?: EndpointTokenConfig;
}

export interface BulkWriteDeps {
  insertMany: (docs: TransactionData[]) => Promise<unknown>;
  updateBalance: (params: {
    user: string;
    incrementValue: number;
    weekly?: WeeklyCharge;
    weeklyCharges?: WeeklyDebit[];
  }) => Promise<unknown>;
}

function calculateTokenValue(
  txData: StandardTxData,
  pricing: PricingFns,
): { tokenValue: number; rate: number } {
  const { tokenType, model, endpointTokenConfig, inputTokenCount, rawAmount, valueKey } = txData;
  const multiplier = Math.abs(
    pricing.getMultiplier({ valueKey, tokenType, model, endpointTokenConfig, inputTokenCount }),
  );
  let rate = multiplier;
  let tokenValue = rawAmount * multiplier;
  if (txData.context === 'incomplete' && tokenType === 'completion') {
    tokenValue = Math.ceil(tokenValue * CANCEL_RATE);
    rate *= CANCEL_RATE;
  }
  return { tokenValue, rate };
}

function calculateStructuredTokenValue(
  txData: StructuredTxData,
  pricing: PricingFns,
): { tokenValue: number; rate: number; rawAmount: number; rateDetail?: Record<string, number> } {
  const { tokenType, model, endpointTokenConfig, inputTokenCount } = txData;

  if (!tokenType) {
    return { tokenValue: txData.rawAmount ?? 0, rate: 0, rawAmount: txData.rawAmount ?? 0 };
  }

  if (tokenType === 'prompt') {
    const inputMultiplier = pricing.getMultiplier({
      tokenType: 'prompt',
      model,
      endpointTokenConfig,
      inputTokenCount,
    });
    const writeMultiplier =
      pricing.getCacheMultiplier({
        cacheType: 'write',
        model,
        endpointTokenConfig,
        inputTokenCount,
      }) ?? inputMultiplier;
    const readMultiplier =
      pricing.getCacheMultiplier({
        cacheType: 'read',
        model,
        endpointTokenConfig,
        inputTokenCount,
      }) ?? inputMultiplier;

    const inputAbs = Math.abs(txData.inputTokens ?? 0);
    const writeAbs = Math.abs(txData.writeTokens ?? 0);
    const readAbs = Math.abs(txData.readTokens ?? 0);
    const totalPromptTokens = inputAbs + writeAbs + readAbs;

    const rate =
      totalPromptTokens > 0
        ? (Math.abs(inputMultiplier * (txData.inputTokens ?? 0)) +
            Math.abs(writeMultiplier * (txData.writeTokens ?? 0)) +
            Math.abs(readMultiplier * (txData.readTokens ?? 0))) /
          totalPromptTokens
        : Math.abs(inputMultiplier);

    const tokenValue = -(
      inputAbs * inputMultiplier +
      writeAbs * writeMultiplier +
      readAbs * readMultiplier
    );

    return {
      tokenValue,
      rate,
      rawAmount: -totalPromptTokens,
      rateDetail: { input: inputMultiplier, write: writeMultiplier, read: readMultiplier },
    };
  }

  const multiplier = pricing.getMultiplier({
    tokenType,
    model,
    endpointTokenConfig,
    inputTokenCount,
  });
  const rawAmount = -Math.abs(txData.rawAmount ?? 0);
  let rate = Math.abs(multiplier);
  let tokenValue = rawAmount * multiplier;

  if (txData.context === 'incomplete' && tokenType === 'completion') {
    tokenValue = Math.ceil(tokenValue * CANCEL_RATE);
    rate *= CANCEL_RATE;
  }

  return { tokenValue, rate, rawAmount };
}

function prepareStandardTx(
  _txData: StandardTxData & {
    balance?: BalanceConfig | null;
    weekly?: WeeklyCharge;
    transactions?: Partial<TTransactionsConfig>;
  },
  pricing: PricingFns,
): PreparedEntry | null {
  const { balance, transactions, weekly, ...txData } = _txData;
  if (txData.rawAmount != null && isNaN(txData.rawAmount)) {
    return null;
  }
  if (transactions?.enabled === false) {
    return null;
  }

  const { tokenValue, rate } = calculateTokenValue(txData, pricing);
  return {
    doc: { ...txData, tokenValue, rate },
    tokenValue,
    balance,
    weekly,
  };
}

function prepareStructuredTx(
  _txData: StructuredTxData & {
    balance?: BalanceConfig | null;
    weekly?: WeeklyCharge;
    transactions?: Partial<TTransactionsConfig>;
  },
  pricing: PricingFns,
): PreparedEntry | null {
  const { balance, transactions, weekly, ...txData } = _txData;
  if (transactions?.enabled === false) {
    return null;
  }

  const { tokenValue, rate, rawAmount, rateDetail } = calculateStructuredTokenValue(
    txData,
    pricing,
  );
  return {
    doc: {
      ...txData,
      tokenValue,
      rate,
      rawAmount,
      ...(rateDetail && { rateDetail }),
    },
    tokenValue,
    balance,
    weekly,
  };
}

export function prepareTokenSpend(
  txData: TxMetadata,
  tokenUsage: TokenUsage,
  pricing: PricingFns,
): PreparedEntry[] {
  const { promptTokens, completionTokens } = tokenUsage;
  const results: PreparedEntry[] = [];
  const normalizedPromptTokens = Math.max(promptTokens ?? 0, 0);

  if (promptTokens !== undefined) {
    const entry = prepareStandardTx(
      {
        ...txData,
        tokenType: 'prompt',
        rawAmount: promptTokens === 0 ? 0 : -normalizedPromptTokens,
        inputTokenCount: normalizedPromptTokens,
      },
      pricing,
    );
    if (entry) {
      results.push(entry);
    }
  }

  if (completionTokens !== undefined) {
    const entry = prepareStandardTx(
      {
        ...txData,
        tokenType: 'completion',
        rawAmount: completionTokens === 0 ? 0 : -Math.max(completionTokens, 0),
        inputTokenCount: normalizedPromptTokens,
      },
      pricing,
    );
    if (entry) {
      results.push(entry);
    }
  }

  return results;
}

export function prepareStructuredTokenSpend(
  txData: TxMetadata,
  tokenUsage: StructuredTokenUsage,
  pricing: PricingFns,
): PreparedEntry[] {
  const { promptTokens, completionTokens } = tokenUsage;
  const results: PreparedEntry[] = [];

  if (promptTokens) {
    const input = Math.max(promptTokens.input ?? 0, 0);
    const write = Math.max(promptTokens.write ?? 0, 0);
    const read = Math.max(promptTokens.read ?? 0, 0);
    const totalInputTokens = input + write + read;
    const entry = prepareStructuredTx(
      {
        ...txData,
        tokenType: 'prompt',
        inputTokens: -input,
        writeTokens: -write,
        readTokens: -read,
        inputTokenCount: totalInputTokens,
      },
      pricing,
    );
    if (entry) {
      results.push(entry);
    }
  }

  if (completionTokens) {
    const totalInputTokens = promptTokens
      ? Math.max(promptTokens.input ?? 0, 0) +
        Math.max(promptTokens.write ?? 0, 0) +
        Math.max(promptTokens.read ?? 0, 0)
      : undefined;
    const entry = prepareStandardTx(
      {
        ...txData,
        tokenType: 'completion',
        rawAmount: -Math.max(completionTokens, 0),
        inputTokenCount: totalInputTokens,
      },
      pricing,
    );
    if (entry) {
      results.push(entry);
    }
  }

  return results;
}

export async function bulkWriteTransactions(
  { user, docs }: { user: string; docs: PreparedEntry[] },
  dbOps: BulkWriteDeps,
): Promise<void> {
  if (!docs.length) {
    return;
  }

  let totalTokenValue = 0;
  let balanceEnabled = false;
  const weeklyCharges = new Map<string, { incrementValue: number; weekly: WeeklyCharge }>();
  const plainDocs = docs.map(({ doc, tokenValue, balance, weekly }) => {
    const policy = resolveWeeklyPolicy(balance?.weekly);
    if (balance?.enabled && policy) {
      const key = JSON.stringify([
        doc.model,
        weekly?.reservationId,
        weekly?.windowStart,
        weekly?.barReservations,
      ]);
      const prior = weeklyCharges.get(key);
      if (prior) {
        prior.incrementValue += tokenValue;
      } else {
        weeklyCharges.set(key, {
          incrementValue: tokenValue,
          weekly: {
            policy,
            model: doc.model,
            reservationId: weekly?.reservationId,
            windowStart: weekly?.windowStart,
            ...(weekly?.barReservations ? { barReservations: weekly.barReservations } : {}),
          },
        });
      }
    } else if (balance?.enabled) {
      balanceEnabled = true;
      totalTokenValue += tokenValue;
    }
    return doc;
  });

  if (balanceEnabled) {
    await dbOps.updateBalance({ user, incrementValue: totalTokenValue });
  }
  if (weeklyCharges.size) {
    await dbOps.updateBalance({
      user,
      incrementValue: 0,
      weeklyCharges: Array.from(weeklyCharges.values(), ({ incrementValue, weekly }) => ({
        amount: -incrementValue,
        weekly,
      })),
    });
  }

  await dbOps.insertMany(plainDocs);
}
export interface FixedSpend {
  /** Positive amount in token credits to charge (1e6 credits = US$1). */
  amount: number;
}

/**
 * Prepares a fixed-charge transaction row for provider-hosted tool costs (web
 * search today) — `tokenType: 'search'`, rate 1, direct debit. NOT `credits`:
 * that type means balance ADDED (auto-refill) in every report and refund
 * script, and spend reports filter it out — a negative `credits` row would
 * silently reduce the "credits added" total.
 *
 * The doc intentionally carries no `model`/`valueKey`/`endpointTokenConfig`:
 * `getMultiplier` prices a credits-like row with a model attached at a token
 * rate (or defaultRate 6), which would silently mis-price the charge; the
 * model is attributed via the same message's token rows instead.
 *
 * Overdraft policy: there is no preflight for hosted-search cost (checkBalance
 * estimates prompt tokens only), so a balance can be driven below zero. The
 * exposure is bounded — `updateBalance` floors `tokenCredits` at `max(0, …)`,
 * so the worst case is one message's search cost absorbed by the tenant.
 */
export function prepareFixedSpend(
  txData: TxMetadata,
  { amount }: FixedSpend,
): PreparedEntry | null {
  const { balance, transactions, weekly, ...base } = txData;
  if (transactions?.enabled === false) {
    return null;
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return null;
  }

  const rawAmount = -amount;
  const doc: TransactionData = {
    ...base,
    tokenType: 'search',
    rawAmount,
    rate: 1,
    tokenValue: rawAmount,
  };
  return { doc, tokenValue: rawAmount, balance, weekly };
}
