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
  cost_source: 'provider' | 'table';
  search_cost_usd: number;
  prompt_tokens: number;
  completion_tokens: number;
}

export type ProviderEvent = ProviderRateLimited | ProviderRequestCost;

export interface ProviderEventEmitter {
  emit(event: ProviderEvent): void;
}
