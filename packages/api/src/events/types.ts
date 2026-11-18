/** Where the provider request originated. */
export type ProviderEventPhase = 'chat' | 'title' | 'summary' | 'tool';

interface ProviderEventInput {
  /**
   * Contract v1: the provider the request was sent through, as the agent run resolved
   * it (`agent.provider` after `initializeAgent`, the value the graph stamps on each
   * usage row), lower-cased on output. Both events read this one source so a rate
   * limit and the cost of the same calls group under the same label: `openrouter` for
   * an OpenRouter endpoint; a custom endpoint the SDK does not know reads as its
   * backing client (`openai`), not its configured name. The configured endpoint name
   * is used only when no provider was resolved.
   *
   * Known limit of v1: distinct custom endpoints served by the same client (two
   * OpenAI-compatible hosts, say) share one label. Telling them apart means carrying
   * the resolved endpoint on every usage row of every billing path, so both events can
   * read it; that is a later revision of this field, not a per-event switch.
   */
  provider: string;
  model: string;
  phase: ProviderEventPhase;
  /** Raw user id: never written, only the HMAC `uid` derived from it is. */
  userId?: string;
}

/** A provider request that ended in rate-limit after the SDK's own retries. */
export interface ProviderRateLimited extends ProviderEventInput {
  event: 'provider_rate_limited';
  code: number;
  retry_after_s: number | null;
}

/** One successful provider response and the cost recorded for it. */
export interface ProviderRequestCost extends ProviderEventInput {
  event: 'provider_request_cost';
  cost_usd: number;
  /**
   * `provider`: the charge the provider reported (OpenRouter `usage.cost`).
   * `table`: priced at the image's table for the billed model — or at the endpoint's
   * yaml `tokenConfig` when it lists the model, which is whatever that card says and
   * may be a resale price with margin rather than spend.
   * `default`: the model has no price anywhere, so billing fell back to the default
   * rate; `cost_usd` is that fallback figure, not spend. Exclude it from spend sums and
   * read its presence as a model missing from the price table.
   */
  cost_source: 'provider' | 'table' | 'default';
  search_cost_usd: number;
  prompt_tokens: number;
  completion_tokens: number;
}

export type ProviderEvent = ProviderRateLimited | ProviderRequestCost;

export interface ProviderEventEmitter {
  emit(event: ProviderEvent): void;
}
