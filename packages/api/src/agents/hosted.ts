import { ProviderId } from 'librechat-data-provider';

/** Per-unit hosted-tool rates in token credits (1e6 = US$1), keyed by provider then unit. */
export type ToolCallRates = Record<string, Record<string, number> | undefined>;

export interface HostedCitation {
  url: string;
  title?: string;
}

export interface HostedSearchContext {
  /** Fixed per-unit rates (`toolCallValues` from data-schemas). */
  rates: ToolCallRates;
  /** Provider that served the call (`agentContext.provider`, fallback-aware). */
  provider?: string;
  /** Model that served the call (fallback-aware); selects Gemini's regime and marks xAI. */
  model?: string;
  /** The call went through the chat/completions body flag (`_lc_hosted_web_search`). */
  hostedWebSearch?: boolean;
}

/** The final message of one model call, as on_chat_model_end delivers it. */
export interface HostedSearchMessage {
  content?: unknown;
  response_metadata?: unknown;
  additional_kwargs?: unknown;
}

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json | undefined {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Json)
    : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(value, 0) : undefined;
}

/**
 * Extracts provider-hosted search citations (url_citation annotations that the
 * Responses converter maps onto text content parts) as unique {url, title}
 * pairs. Empty for providers/responses without hosted search.
 */
export function extractHostedCitations(content: unknown): HostedCitation[] {
  const citations: HostedCitation[] = [];
  if (!Array.isArray(content)) {
    return citations;
  }
  const seen = new Set<string>();
  for (const part of content) {
    const annotations = asRecord(part)?.annotations;
    if (!Array.isArray(annotations)) {
      continue;
    }
    for (const entry of annotations) {
      const annotation = asRecord(entry);
      const url = annotation?.url;
      if (annotation?.source !== 'url_citation' || typeof url !== 'string' || !url) {
        continue;
      }
      if (seen.has(url)) {
        continue;
      }
      seen.add(url);
      const title = typeof annotation.title === 'string' ? annotation.title : undefined;
      citations.push({ url, title });
    }
  }
  return citations;
}

const GROK_MODEL = /(^|\/)grok-/i;

/**
 * Whether xAI served a Responses API call. The tenants serve Grok as a custom
 * endpoint named "Grok" (a reserved name would pin the endpoint to the xAI
 * client and lose the Responses API path), so the agent provider is `openai`
 * and the tag alone cannot tell. Every xAI model id is `grok-*`, and the served
 * model is fallback-aware, so it marks xAI wherever Grok ran.
 */
function servedByXai({ provider, model }: HostedSearchContext): boolean {
  return provider === ProviderId.xai || (model != null && GROK_MODEL.test(model));
}

/** Gemini grounding as LangChain leaves it on the final message: Vertex merges
 *  generationInfo into `response_metadata.grounding_metadata` when streaming,
 *  non-streaming generations carry `groundingMetadata`, and the Gemini API
 *  client puts it on `additional_kwargs.groundingMetadata`. */
function findGroundingMetadata(message: HostedSearchMessage): Json | undefined {
  const metadata = asRecord(message.response_metadata);
  const kwargs = asRecord(message.additional_kwargs);
  return (
    asRecord(metadata?.grounding_metadata) ??
    asRecord(metadata?.groundingMetadata) ??
    asRecord(kwargs?.groundingMetadata)
  );
}

/** Gemini generation from the model id (`gemini-3.7-flash`, `gemini-2-5-pro`). */
function geminiMajor(model: string | undefined): number | undefined {
  const match = model ? /gemini-(\d+)/i.exec(model) : null;
  return match ? Number(match[1]) : undefined;
}

/**
 * Google bills grounding by a different unit per generation (Vertex AI
 * pricing, read 2026-11-10):
 *  - Gemini 3 and newer: "each individual Grounding Query performed", sources
 *    or not. Streaming concatenates `webSearchQueries` arrays chunk by chunk,
 *    so the queries are counted once per distinct text — a model repeating a
 *    query verbatim is undercounted, never the reverse.
 *  - Gemini 2.x: one Grounding Prompt however many queries it ran, and only
 *    when it returned a web source.
 * Both need `webSearchQueries`: the URL Context tool also leaves web
 * `groundingChunks` (the pages it fetched) without searching, and costs tokens
 * only.
 *
 * The free allowance (5,000 queries a month on Gemini 3+, 1,500 or 10,000
 * prompts a day on 2.x) is the billing ACCOUNT's, shared by every tenant on it,
 * so a tenant cannot know whether its own call fell inside it: every grounded
 * call is charged the full rate. A model id without a Gemini version bills per
 * query, the current model line's unit.
 */
function googleGroundingCost(
  grounding: Json,
  model: string | undefined,
  rates: ToolCallRates,
): number {
  const table = rates.google;
  const queries = Array.isArray(grounding.webSearchQueries)
    ? new Set(grounding.webSearchQueries.filter((q): q is string => typeof q === 'string' && !!q))
    : new Set<string>();
  if (!table || queries.size === 0) {
    return 0;
  }
  const major = geminiMajor(model);
  if (major == null || major >= 3) {
    return queries.size * (table.grounding_query ?? 0);
  }
  const chunks = Array.isArray(grounding.groundingChunks) ? grounding.groundingChunks : [];
  const hasWebSource = chunks.some(
    (chunk) => typeof asRecord(asRecord(chunk)?.web)?.uri === 'string',
  );
  return hasWebSource ? (table.grounded_prompt ?? 0) : 0;
}

/**
 * Anthropic bills each web search performed; a search that fails with an error
 * is not billed (platform.claude.com/docs/en/about-claude/pricing, 2026-11-10).
 * Non-streaming responses carry `usage.server_tool_use.web_search_requests`.
 * Streaming does not: the counter arrives on `message_delta`, which the
 * converter drops, and `response_metadata.usage` keeps the `message_start`
 * snapshot — `web_search_requests: 0`. The content blocks survive both paths:
 * one `web_search_tool_result` per search, an error object instead of the
 * result list when it failed.
 */
function anthropicSearchCount(message: HostedSearchMessage): number {
  const usage = asRecord(asRecord(message.response_metadata)?.usage);
  const reported = count(asRecord(usage?.server_tool_use)?.web_search_requests) ?? 0;
  if (reported > 0) {
    return reported;
  }
  if (!Array.isArray(message.content)) {
    return 0;
  }
  return message.content.filter((block) => {
    const record = asRecord(block);
    return record?.type === 'web_search_tool_result' && Array.isArray(record.content);
  }).length;
}

/**
 * Derives the provider-hosted tool cost (web search today) in token credits
 * (1e6 credits = US$1) from what survives the LangChain converters on the
 * final message of one model call:
 *
 *  1. OpenRouter (chat completions, streamed): the final usage chunk carries
 *     raw `response_metadata.usage` with `cost` plus
 *     `cost_details.upstream_inference_cost`; the delta is what OpenRouter
 *     charged for add-ons (web plugin searches / page reads) on top of
 *     inference — priced from the response, not from a table.
 *  2. Maritaca-style counters `usage.tool_execution_details` (`web_search_calls`,
 *     `page_reads`) when the provider surfaces them in raw usage. This shape is
 *     Maritaca-specific today, so it prices with the maritaca table regardless
 *     of the provider tag. MEASURED: chat/completions with `web_search: true`
 *     populates the counters and keeps the full raw `usage` object in
 *     `response_metadata` — which is why llm.ts routes
 *     `serverToolsStreaming: false` endpoints to the chat/completions body flag
 *     instead of the Responses API.
 *  3. Google grounding (`googleGroundingCost`) and Anthropic server-side web
 *     search (`anthropicSearchCount`).
 *  4. OpenAI/xAI Responses API: `web_search_call` items in
 *     `response_metadata.output`, priced per call from the table of whoever
 *     served the call (`servedByXai`). xAI bills only successful calls and
 *     reports them as `usage.server_side_tool_usage_details.web_search_calls`
 *     (docs.x.ai/developers/tools/tool-usage-details, 2026-11-10); that counter
 *     survives streaming only, so non-streaming counts the completed items.
 *  5. Hosted web search without any surviving counter: when the caller
 *     confirms the hosted path (`hostedWebSearch`) and url_citation annotations
 *     are present in the message content, bill ONE flat search call.
 *     Undercounts multi-search responses and page_reads by design. NOTE:
 *     Maritaca's /responses mode reaches here with empty evidence (annotations
 *     `[]`, counters `null`) — it must not be used for search billing; their
 *     chat/completions mode (case 2) is the only one that meters.
 *
 * Returns 0 when nothing billable is found.
 */
export function extractSearchCost(
  output: HostedSearchMessage | null | undefined,
  context: HostedSearchContext,
): number {
  const message = output ?? {};
  const metadata = asRecord(message.response_metadata) ?? {};
  const usage = asRecord(metadata.usage);
  const { rates } = context;

  if (usage) {
    if (typeof usage.cost === 'number' && usage.cost_details) {
      const upstream = asRecord(usage.cost_details)?.upstream_inference_cost;
      if (typeof upstream === 'number') {
        return Math.max((usage.cost - upstream) * 1e6, 0);
      }
      return 0;
    }
    const toolDetails = asRecord(usage.tool_execution_details);
    const calls = count(toolDetails?.web_search_calls);
    const reads = count(toolDetails?.page_reads);
    if (calls != null || reads != null) {
      const maritaca = rates.maritaca ?? {};
      return (
        (calls ?? 0) * (maritaca.web_search_call ?? 0) + (reads ?? 0) * (maritaca.page_read ?? 0)
      );
    }
  }

  const grounding = findGroundingMetadata(message);
  if (grounding) {
    return googleGroundingCost(grounding, context.model, rates);
  }

  /* Keyed on the response shape, not the provider tag: the blocks and the
   * counter are Anthropic's whatever endpoint served Claude. */
  const claudeSearches = anthropicSearchCount(message);
  if (claudeSearches > 0) {
    return claudeSearches * (rates.anthropic?.web_search_call ?? 0);
  }

  const outputs = Array.isArray(metadata.output) ? metadata.output : [];
  const searchCalls = outputs.filter((item) => asRecord(item)?.type === 'web_search_call');
  if (searchCalls.length === 0) {
    return context.hostedWebSearch === true && extractHostedCitations(message.content).length > 0
      ? (rates.maritaca?.web_search_call ?? 0)
      : 0;
  }
  if (servedByXai(context)) {
    const reported = count(asRecord(usage?.server_side_tool_usage_details)?.web_search_calls);
    const completed = searchCalls.filter((item) => {
      const status = asRecord(item)?.status;
      return status == null || status === 'completed';
    }).length;
    return (reported ?? completed) * (rates.xai?.web_search_call ?? 0);
  }
  const perCall =
    (context.provider ? rates[context.provider]?.web_search_call : undefined) ??
    rates.openai?.web_search_call ??
    0;
  return searchCalls.length * perCall;
}

/** The slice of an agent context the search cost reads. */
export interface HostedSearchAgentContext {
  clientOptions?: { _lc_hosted_web_search?: unknown } | null;
}

/**
 * Tags one model call's usage row with its provider-hosted search cost, for
 * recordCollectedUsage to debit as a `search` row. Every on_chat_model_end
 * handler that collects usage (chat, OpenAI-compatible API, Responses API)
 * goes through here, so no route serves a search the balance does not pay.
 * Mutates and returns `usage`; the row is untouched when nothing was searched.
 */
export function withHostedSearchCost<T extends { provider?: string; model?: string }>(
  usage: T & { search_cost?: number },
  output: HostedSearchMessage | null | undefined,
  agentContext: HostedSearchAgentContext | null | undefined,
  rates: ToolCallRates,
): T & { search_cost?: number } {
  const searchCost = extractSearchCost(output, {
    rates,
    provider: usage.provider,
    model: usage.model,
    hostedWebSearch: agentContext?.clientOptions?._lc_hosted_web_search === true,
  });
  if (searchCost > 0) {
    usage.search_cost = searchCost;
  }
  return usage;
}
