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
  /** Model that served the call; selects Gemini's billing regime. */
  model?: string;
  /** Endpoint base URL: a custom endpoint keeps provider `openai` whoever serves it. */
  baseURL?: string;
  /** The call went through the chat/completions body flag (`_lc_hosted_web_search`). */
  hostedWebSearch?: boolean;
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

/**
 * The tenants serve Grok as a custom endpoint named "Grok" — a reserved name
 * would pin the endpoint to the xAI client and lose the Responses API path — so
 * the agent provider is `openai` and only the base URL says who bills the call.
 */
function isXaiHost(baseURL: string | undefined): boolean {
  if (!baseURL) {
    return false;
  }
  try {
    const { hostname } = new URL(baseURL);
    return hostname === 'x.ai' || hostname.endsWith('.x.ai');
  } catch {
    return false;
  }
}

function rateTable(context: HostedSearchContext): Record<string, number> | undefined {
  const { rates, provider, baseURL } = context;
  if (isXaiHost(baseURL)) {
    return rates.xai;
  }
  return (provider ? rates[provider] : undefined) ?? rates.openai;
}

/** Gemini grounding as LangChain leaves it on the final message: Vertex merges
 *  generationInfo into `response_metadata.grounding_metadata` when streaming,
 *  non-streaming generations carry `groundingMetadata`, and the Gemini API
 *  client puts it on `additional_kwargs.groundingMetadata`. */
function findGroundingMetadata(message: Json): Json | undefined {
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
 * Google bills grounding only when the prompt returned web sources, and by a
 * different unit per generation (Vertex AI pricing, read 2026-11-10):
 *  - Gemini 3 and newer: each Grounding Query the model ran. Streaming
 *    concatenates `webSearchQueries` arrays chunk by chunk, so the queries are
 *    counted once per distinct text; a grounded answer without the list is one.
 *  - Gemini 2.x: one Grounding Prompt, however many queries it ran.
 *
 * The free allowance (5,000 queries a month on Gemini 3+, 1,500 or 10,000
 * prompts a day on 2.x) is the billing ACCOUNT's, shared by every tenant on it,
 * so a tenant cannot know whether its own call fell inside it: every grounded
 * call is charged the full rate. An unknown Gemini generation bills per query,
 * the current model line's unit.
 */
function googleGroundingCost(
  grounding: Json,
  model: string | undefined,
  rates: ToolCallRates,
): number {
  const chunks = Array.isArray(grounding.groundingChunks) ? grounding.groundingChunks : [];
  const hasWebSource = chunks.some(
    (chunk) => typeof asRecord(asRecord(chunk)?.web)?.uri === 'string',
  );
  if (!hasWebSource) {
    return 0;
  }
  const table = rates.google;
  if (!table) {
    return 0;
  }
  const major = geminiMajor(model);
  if (major != null && major < 3) {
    return table.grounded_prompt ?? 0;
  }
  const queries = Array.isArray(grounding.webSearchQueries)
    ? new Set(grounding.webSearchQueries.filter((q): q is string => typeof q === 'string' && !!q))
    : new Set<string>();
  return Math.max(queries.size, 1) * (table.grounding_query ?? 0);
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
function anthropicSearchCount(message: Json): number {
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
 *     serves the endpoint. xAI bills only successful calls and reports them as
 *     `usage.server_side_tool_usage_details.web_search_calls`
 *     (docs.x.ai/developers/tools/tool-usage-details, 2026-11-10); that counter
 *     survives streaming only, so non-streaming counts the items not marked
 *     failed.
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
export function extractSearchCost(output: unknown, context: HostedSearchContext): number {
  const message = asRecord(output) ?? {};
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

  if (context.provider === 'anthropic') {
    return anthropicSearchCount(message) * (rates.anthropic?.web_search_call ?? 0);
  }

  const outputs = Array.isArray(metadata.output) ? metadata.output : [];
  const searchCalls = outputs.filter((item) => asRecord(item)?.type === 'web_search_call');
  if (searchCalls.length > 0) {
    const table = rateTable(context);
    const perCall = table?.web_search_call ?? 0;
    if (isXaiHost(context.baseURL)) {
      const reported = count(asRecord(usage?.server_side_tool_usage_details)?.web_search_calls);
      const billed =
        reported ?? searchCalls.filter((item) => asRecord(item)?.status !== 'failed').length;
      return billed * perCall;
    }
    return searchCalls.length * perCall;
  }

  if (context.hostedWebSearch === true && extractHostedCitations(message.content).length > 0) {
    return rates.maritaca?.web_search_call ?? 0;
  }
  return 0;
}
