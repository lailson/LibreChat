import { Run, Providers, createMetadataAggregator } from '@librechat/agents';
import type { TConversation } from 'librechat-data-provider';
import type { MessageContentComplex, ClientOptions } from '@librechat/agents';
import type { AppConfig } from '@librechat/data-schemas';
import type { ServerRequest, EndpointDbMethods } from '~/types';
import type { UsageMetadata } from '~/stream/interfaces/IJobStore';
import { resolveTitleConfig } from '~/endpoints/titleConfig';
import { sanitizeTitle, DEFAULT_TITLE_FALLBACK } from '~/utils/sanitizeTitle';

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
  appConfig: AppConfig;
  conversation: Pick<TConversation, 'conversationId' | 'endpoint' | 'model'>;
  /** Up to N exchanges, in conversation (tree) order. */
  rounds: TitleRound[];
  signal: AbortSignal;
  db: EndpointDbMethods;
  /** When set, overrides the endpoint/provider/model derived from `conversation`. */
  titleSource?: TitleSource;
}

export interface GenerateConversationTitleResult {
  title?: string;
  collectedUsage: UsageMetadata[];
}

interface RawTitleMetadata {
  usage?: {
    prompt_tokens?: number;
    input_tokens?: number;
    inputTokens?: number;
    completion_tokens?: number;
    output_tokens?: number;
    outputTokens?: number;
  };
  tokenUsage?: {
    promptTokens?: number;
    completionTokens?: number;
  };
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
 * Stamps each entry with the model that generated the title, so the transaction is
 * priced on it rather than on the caller's fallback (`conversation.model`, which is
 * unset on agent conversations and is not the title model when `titleModel` is set).
 */
const mapCollectedUsage = (
  collected: Record<string, unknown>[],
  model: string | undefined,
): UsageMetadata[] =>
  collected.map((item) => {
    const meta = item as RawTitleMetadata;
    if (meta.usage) {
      return {
        input_tokens: meta.usage.prompt_tokens || meta.usage.input_tokens || meta.usage.inputTokens,
        output_tokens:
          meta.usage.completion_tokens || meta.usage.output_tokens || meta.usage.outputTokens,
        model,
      };
    }
    if (meta.tokenUsage) {
      return {
        input_tokens: meta.tokenUsage.promptTokens,
        output_tokens: meta.tokenUsage.completionTokens,
        model,
      };
    }
    return {};
  });

/**
 * Generates a conversation title on demand from up to N rounds of context,
 * outside of a live chat stream. Reuses the per-endpoint title configuration
 * (`resolveTitleConfig`) and a lightweight, title-only `Run`.
 */
export async function generateConversationTitle(
  params: GenerateConversationTitleParams,
): Promise<GenerateConversationTitleResult> {
  const { req, appConfig, conversation, rounds, signal, db, titleSource } = params;
  const conversationId = conversation.conversationId ?? '';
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

  /**
   * `Run#generateTitle` initializes its own model from `provider`/`clientOptions` and
   * never executes the graph, so a minimal title-only run is sufficient.
   */
  const run = await Run.create({
    runId: `title-${conversationId}`,
    graphConfig: {
      llmConfig: { ...(cfg.clientOptions as ClientOptions), provider: cfg.provider as Providers },
    },
  });

  const packed = packRounds(rounds, cfg.titlePromptTemplate);

  const result = await run.generateTitle({
    provider: cfg.provider as Providers,
    clientOptions: cfg.clientOptions,
    inputText: packed.inputText,
    contentParts: packed.contentParts,
    titleMethod: cfg.titleMethod,
    titlePrompt: cfg.titlePrompt,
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
  /** Same source the live auto-title path records (`AgentClient#titleConvo`). */
  const titleModel = (cfg.clientOptions as { model?: string }).model ?? model ?? undefined;
  return { title, collectedUsage: mapCollectedUsage(collected, titleModel) };
}
