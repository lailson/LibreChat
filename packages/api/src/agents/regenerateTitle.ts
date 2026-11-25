import { logger } from '@librechat/data-schemas';
import { Run, Providers, createMetadataAggregator } from '@librechat/agents';
import type { MessageContentComplex, ClientOptions } from '@librechat/agents';
import type { TConversation } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { CheckBalanceDeps, BalanceReservation } from '~/middleware/checkBalance';
import type { ServerRequest, EndpointDbMethods, EndpointTokenConfig } from '~/types';
import type { UsageMetadata } from '~/stream/interfaces/IJobStore';
import type { RecordUsageDeps } from '~/agents/usage';
import {
  checkBalance,
  weeklyChargeContext,
  InsufficientBalanceError,
} from '~/middleware/checkBalance';
import { sanitizeTitle, DEFAULT_TITLE_FALLBACK } from '~/utils/sanitizeTitle';
import { mapCollectedMetadataToUsage } from '~/agents/activityLabels/host';
import { getBalanceConfig, getTransactionsConfig } from '~/app/config';
import { resolveTitleConfig } from '~/endpoints/titleConfig';
import { getTokenizerEncoding } from '~/agents/client';
import { DEFAULT_TITLE_PROMPT } from '~/prompts/title';
import { recordCollectedUsage } from '~/agents/usage';
import Tokenizer from '~/utils/tokenizer';

/** A single conversation exchange: one user message + the assistant's reply. */
export interface TitleRound {
  user: string;
  assistant: string;
}

/**
 * Overrides for resolving the title provider/model. Used for Agent conversations,
 * where `conversation.endpoint` is the generic `'agents'` rather than a real provider.
 */
export interface TitleSource {
  endpoint: string;
  provider?: string;
  model?: string | null;
}

export interface GenerateConversationTitleParams {
  req: ServerRequest;
  res?: Response;
  appConfig: AppConfig;
  conversation: Pick<TConversation, 'conversationId' | 'endpoint' | 'model'>;
  /** Up to N exchanges, in conversation (tree) order. */
  rounds: TitleRound[];
  signal: AbortSignal;
  db: EndpointDbMethods;
  /** When set, overrides the endpoint/provider/model derived from `conversation`. */
  titleSource?: TitleSource;
  billing: CheckBalanceDeps & RecordUsageDeps;
}

/** Missing host wiring must fail before any paid provider work, even with balances disabled. */
export class TitleBillingUnavailableError extends Error {
  constructor() {
    super('Title billing is unavailable');
    this.name = 'TitleBillingUnavailableError';
  }
}

export interface GenerateConversationTitleResult {
  title?: string;
  collectedUsage: UsageMetadata[];
  /** Model that generated the title, to bill `collectedUsage` on. */
  model?: string;
  /** Price card of the title endpoint, to bill `collectedUsage` with. */
  endpointTokenConfig?: EndpointTokenConfig;
}

const formatRounds = (rounds: TitleRound[]): string =>
  rounds.map((round) => `User: ${round.user}\nAI: ${round.assistant}`).join('\n\n');

/**
 * Packs the conversation rounds into the inputs accepted by `Run#generateTitle`.
 *
 * The agents-package title chain only exposes `{input}`/`{output}` placeholders.
 * When a custom `titlePromptTemplate` is configured, honor it by mapping all user
 * turns to `{input}` and all assistant turns to `{output}`. Otherwise pack the full
 * transcript into `{input}` and render it verbatim via a `{input}` template.
 */
export const packRounds = (
  rounds: TitleRound[],
  titlePromptTemplate?: string,
): { inputText: string; contentParts: MessageContentComplex[]; titlePromptTemplate: string } => {
  if (titlePromptTemplate) {
    return {
      inputText: rounds.map((round) => round.user).join('\n'),
      contentParts: [
        { type: 'text', text: rounds.map((round) => round.assistant).join('\n') },
      ] as MessageContentComplex[],
      titlePromptTemplate,
    };
  }

  return {
    inputText: formatRounds(rounds),
    contentParts: [],
    titlePromptTemplate: '{input}',
  };
};

/**
 * Generates a conversation title on demand from up to N rounds of context,
 * outside of a live chat stream. Reuses the per-endpoint title configuration
 * (`resolveTitleConfig`) and a lightweight, title-only `Run`.
 */
export async function generateConversationTitle(
  params: GenerateConversationTitleParams,
): Promise<GenerateConversationTitleResult> {
  const { req, appConfig, conversation, rounds, signal, db, titleSource, billing } = params;
  const conversationId = conversation.conversationId ?? '';
  const userId = req.user?.id;
  if (!userId) {
    throw new Error('Title generation requires an authenticated user');
  }
  if (!billing) {
    throw new TitleBillingUnavailableError();
  }
  const endpoint = titleSource?.endpoint ?? conversation.endpoint ?? '';
  const model = titleSource?.model ?? conversation.model;

  if (!rounds.length) {
    return { title: undefined, collectedUsage: [] };
  }

  const cfg = await resolveTitleConfig({
    req,
    appConfig,
    endpoint,
    model,
    provider: titleSource?.provider ?? endpoint,
    db,
    headersBody: { conversationId },
  });

  if (!cfg) {
    return { title: undefined, collectedUsage: [] };
  }

  const { handleLLMEnd, collected } = createMetadataAggregator();
  const packed = packRounds(rounds, cfg.titlePromptTemplate);
  const balanceConfig = getBalanceConfig(appConfig);
  let reservation: BalanceReservation | undefined;
  if (balanceConfig?.enabled) {
    const countTokens = await Tokenizer.createExactTokenCounter(getTokenizerEncoding(cfg.model));
    const promptText = `${cfg.titlePrompt ?? DEFAULT_TITLE_PROMPT}\n${cfg.titlePromptTemplate ?? ''}\n${formatRounds(rounds)}`;
    signal.throwIfAborted();
    reservation = await checkBalance(
      {
        req,
        res: params.res,
        txData: {
          user: userId,
          tokenType: 'prompt',
          amount: Math.max(1, countTokens(promptText)),
          endpoint: cfg.endpoint,
          model: cfg.model,
          endpointTokenConfig: cfg.endpointTokenConfig,
        },
      },
      { ...billing, balanceConfig },
    );
  }

  /**
   * `Run#generateTitle` initializes its own model from `provider`/`clientOptions` and
   * never executes the graph, so a minimal title-only run is sufficient.
   */
  try {
    signal.throwIfAborted();
    const run = await Run.create({
      runId: `title-${conversationId}`,
      graphConfig: {
        llmConfig: { ...(cfg.clientOptions as ClientOptions), provider: cfg.provider as Providers },
      },
    });

    const result = await run.generateTitle({
      provider: cfg.provider as Providers,
      clientOptions: cfg.clientOptions,
      inputText: packed.inputText,
      contentParts: packed.contentParts,
      titleMethod: cfg.titleMethod,
      titlePrompt: cfg.titlePrompt ?? DEFAULT_TITLE_PROMPT,
      titlePromptTemplate: packed.titlePromptTemplate,
      chainOptions: {
        signal,
        callbacks: [{ handleLLMEnd }],
        configurable: {
          thread_id: conversationId,
          user_id: req.user?.id,
        },
      },
    });

    const sanitized = result?.title ? sanitizeTitle(result.title) : undefined;
    /** Treat the sanitizer's empty-input fallback as a failure on the on-demand path. */
    const title = sanitized && sanitized !== DEFAULT_TITLE_FALLBACK ? sanitized : undefined;
    return {
      title,
      /** Cache details and the title provider ride on every row: `splitUsage` reads the
       *  provider to know whether cache is already inside `input_tokens`. */
      collectedUsage: mapCollectedMetadataToUsage(collected).map((usage) =>
        cfg.provider ? { ...usage, provider: cfg.provider } : usage,
      ),
      model: cfg.model,
      endpointTokenConfig: cfg.endpointTokenConfig,
    };
  } finally {
    // The shared recorder starts non-bulk spends without awaiting them. Keep this
    // request's reservation until those writes settle and redact their errors here.
    const pending: Promise<void>[] = [];
    const track = (spend: () => Promise<unknown>): Promise<void> => {
      const operation = Promise.resolve()
        .then(spend)
        .then(
          () => undefined,
          () => {
            logger.error('[generateConversationTitle] Usage recording failed');
          },
        );
      pending.push(operation);
      return operation;
    };
    try {
      try {
        await recordCollectedUsage(
          {
            ...billing,
            spendTokens: (...args) => track(() => billing.spendTokens(...args)),
            spendStructuredTokens: (...args) => track(() => billing.spendStructuredTokens(...args)),
          },
          {
            user: userId,
            conversationId,
            collectedUsage: mapCollectedMetadataToUsage(collected).map((usage) =>
              cfg.provider ? { ...usage, provider: cfg.provider } : usage,
            ),
            context: 'title',
            model: cfg.model,
            endpointTokenConfig: cfg.endpointTokenConfig,
            balance: balanceConfig,
            weekly: weeklyChargeContext(balanceConfig, reservation),
            transactions: getTransactionsConfig(appConfig),
          },
        );
      } catch {
        logger.error('[generateConversationTitle] Usage recording failed');
      }
      await Promise.all(pending);
    } finally {
      await reservation?.release();
    }
  }
}

/** Translate admission failures without disclosing provider or database diagnostics. */
export function sendTitleGenerationError(error: unknown, res: Response): void {
  if (res.headersSent) {
    return;
  }
  if (error instanceof TitleBillingUnavailableError) {
    res
      .status(503)
      .json({ code: 'title_billing_unavailable', message: 'Title billing is unavailable' });
    return;
  }
  if (error instanceof InsufficientBalanceError) {
    res.status(402).json({ message: 'Insufficient balance', code: 'insufficient_quota' });
    return;
  }
  res.status(500).json({ message: 'Error regenerating conversation title' });
}
