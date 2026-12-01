/**
 * Token Pricing Configuration
 *
 * Pattern Matching
 * ================
 * `findMatchingPattern` uses `modelName.includes(key)` and selects the **longest**
 * matching key. If a key's length equals the model name's length (exact match), it
 * returns immediately — no further keys are checked.
 *
 * For keys of different lengths, definition order does not affect the result — the
 * longest match always wins. For **same-length ties**, the function iterates in
 * reverse, so the last-defined key wins. Key ordering therefore matters for:
 * 1. **Performance**: list older/legacy models first, newer models last — newer
 *    models are more commonly used and will match earlier in the reverse scan.
 * 2. **Same-length tie-breaking**: when two keys of equal length both match,
 *    the last-defined key wins.
 *
 * What this table does NOT decide
 * ===============================
 * `endpointTokenConfig` — the per-model rate card a custom endpoint declares in
 * librechat.yaml — short-circuits `getMultiplier` and `getCacheMultiplier`,
 * which never consult this file when one is present. So for a tenant whose
 * endpoint carries one, editing a number here changes nothing at all, and a
 * PARTIAL card sends every model it omits to `defaultRate` 6.00.
 *
 * There are two ways an endpoint acquires one: a hand-written `tokenConfig`
 * block, or `models.fetch: true`, which makes custom/initialize.ts build a card
 * from the provider catalog — where `processModelData` hardcodes
 * `openrouter/auto` at 10.00/30.00. The fleet is `models.fetch: false`
 * everywhere, so that second path is dead today.
 *
 * Read that before concluding a rate here is live anywhere.
 */

export interface TxDeps {
  /** From @librechat/api — matches a model name to a canonical key. */
  matchModelName: (model: string, endpoint?: string) => string | undefined;
  /** From @librechat/api — finds the longest key in `values` whose key is a substring of `model`. */
  findMatchingPattern: (
    model: string,
    values: Record<string, number | Record<string, number>>,
  ) => string | undefined;
  /** Epoch milliseconds that `datedTokenValues` is read against. Defaults to `Date.now`. */
  now?: () => number;
}

export const defaultRate = 6;

/**
 * Fixed, per-unit charges for provider-hosted tools (server-side web search
 * today) in token credits — 1e6 credits = US$1. These are billed as separate
 * `tokenType: 'search'` transaction rows at rate 1 — a direct debit, never
 * through the token rate tables above.
 *
 * NÃO é `'credits'`, e a diferença inverte o sinal: `'credits'` marca saldo
 * ADICIONADO (auto-refill, top-up) e é filtrado dos relatórios de gasto
 * (`config/generate-cost-report.js` soma essas linhas como crédito concedido,
 * `refund-pricing-errors.js` as trata como reembolso). Este comentário dizia
 * `'credits'` e a implementação sempre gravou `'search'`
 * (`packages/api/src/agents/transactions.ts`, `prepareFixedSpend`) — quem
 * "alinhasse o código à doc" transformaria a cobrança da busca em reembolso e
 * ainda inflaria o total de crédito concedido. Corrigido em 18/09 depois de
 * dois pareceres independentes chegarem à mesma conclusão.
 *
 * Sources (verify on change, values move):
 *  - Maritaca: docs.maritaca.ai/pt/precos — R$ 0,0165/busca, R$ 0,066/página
 *    lida (2026-11-14, unchanged since 2026-09-14), converted
 *    at the fixed R$ 5.50/USD divisor used by the sabia token entries
 *    (a commercial price, task #495 — not the exchange rate).
 *  - OpenAI: web_search hosted tool, US$ 10/1k calls = $0.01/call
 *    (developers.openai.com/api/docs/pricing, 2026-11-10, unchanged).
 *  - xAI: web_search tool, US$ 5/1k calls = $0.005/call
 *    (docs.x.ai/developers/pricing, 2026-11-10). The $10 this carried was an
 *    assumption copied from OpenAI; xAI has listed $5 since its 2025-11-19
 *    tool price cut. X Search is a different tool, billed per item since
 *    2026-09-21 ($5/1k posts, $10/1k profiles) — nothing here debits it.
 *  - Anthropic: web search server tool, US$ 10/1k searches = $0.01/search;
 *    a search that errors is not billed
 *    (platform.claude.com/docs/en/about-claude/pricing, 2026-11-10).
 *  - Google (Vertex AI, which serves Gemini to the fleet; the Gemini API lists
 *    the same rates): Grounding with Google Search
 *    (cloud.google.com/vertex-ai/generative-ai/pricing, 2026-11-10).
 *      · Gemini 3+: US$ 14/1k Grounding Queries = $0.014/query, each query
 *        performed.
 *      · Gemini 2.x: US$ 35/1k Grounding Prompts = $0.035/prompt, only when
 *        the prompt returns web sources.
 *    The free allowance (5,000 queries/month on 3+; 1,500 or 10,000
 *    prompts/day on 2.x) belongs to the billing account every tenant shares,
 *    so it is never netted here: each grounded call pays the full rate.
 * OpenRouter is absent on purpose: its add-on cost is read per response as
 * `usage.cost - cost_details.upstream_inference_cost`, not priced from a table.
 */
export const toolCallValues: Record<string, Record<string, number>> = {
  maritaca: {
    web_search_call: 3000,
    page_read: 12000,
  },
  openai: {
    web_search_call: 10000,
  },
  xai: {
    web_search_call: 5000,
  },
  anthropic: {
    web_search_call: 10000,
  },
  google: {
    grounding_query: 14000,
    grounded_prompt: 35000,
  },
};

/** AWS Bedrock pricing (source: https://aws.amazon.com/bedrock/pricing/) */
const bedrockValues: Record<string, { prompt: number; completion: number }> = {
  llama2: { prompt: 0.75, completion: 1.0 },
  'llama-2': { prompt: 0.75, completion: 1.0 },
  'llama2-13b': { prompt: 0.75, completion: 1.0 },
  'llama2:70b': { prompt: 1.95, completion: 2.56 },
  'llama2-70b': { prompt: 1.95, completion: 2.56 },
  llama3: { prompt: 0.3, completion: 0.6 },
  'llama-3': { prompt: 0.3, completion: 0.6 },
  'llama3-8b': { prompt: 0.3, completion: 0.6 },
  'llama3:8b': { prompt: 0.3, completion: 0.6 },
  'llama3-70b': { prompt: 2.65, completion: 3.5 },
  'llama3:70b': { prompt: 2.65, completion: 3.5 },
  'llama3-1': { prompt: 0.22, completion: 0.22 },
  'llama3-1-8b': { prompt: 0.22, completion: 0.22 },
  'llama3-1-70b': { prompt: 0.72, completion: 0.72 },
  'llama3-1-405b': { prompt: 2.4, completion: 2.4 },
  'llama3-2': { prompt: 0.1, completion: 0.1 },
  'llama3-2-1b': { prompt: 0.1, completion: 0.1 },
  'llama3-2-3b': { prompt: 0.15, completion: 0.15 },
  'llama3-2-11b': { prompt: 0.16, completion: 0.16 },
  'llama3-2-90b': { prompt: 0.72, completion: 0.72 },
  'llama3-3': { prompt: 2.65, completion: 3.5 },
  'llama3-3-70b': { prompt: 2.65, completion: 3.5 },
  'llama3.1': { prompt: 0.22, completion: 0.22 },
  'llama3.1:8b': { prompt: 0.22, completion: 0.22 },
  'llama3.1:70b': { prompt: 0.72, completion: 0.72 },
  'llama3.1:405b': { prompt: 2.4, completion: 2.4 },
  'llama3.2': { prompt: 0.1, completion: 0.1 },
  'llama3.2:1b': { prompt: 0.1, completion: 0.1 },
  'llama3.2:3b': { prompt: 0.15, completion: 0.15 },
  'llama3.2:11b': { prompt: 0.16, completion: 0.16 },
  'llama3.2:90b': { prompt: 0.72, completion: 0.72 },
  'llama3.3': { prompt: 2.65, completion: 3.5 },
  'llama3.3:70b': { prompt: 2.65, completion: 3.5 },
  'llama-3.1': { prompt: 0.22, completion: 0.22 },
  'llama-3.1-8b': { prompt: 0.22, completion: 0.22 },
  'llama-3.1-70b': { prompt: 0.72, completion: 0.72 },
  'llama-3.1-405b': { prompt: 2.4, completion: 2.4 },
  'llama-3.2': { prompt: 0.1, completion: 0.1 },
  'llama-3.2-1b': { prompt: 0.1, completion: 0.1 },
  'llama-3.2-3b': { prompt: 0.15, completion: 0.15 },
  'llama-3.2-11b': { prompt: 0.16, completion: 0.16 },
  'llama-3.2-90b': { prompt: 0.72, completion: 0.72 },
  'llama-3.3': { prompt: 2.65, completion: 3.5 },
  'llama-3.3-70b': { prompt: 2.65, completion: 3.5 },
  'mistral-7b': { prompt: 0.15, completion: 0.2 },
  'mistral-small': { prompt: 0.15, completion: 0.2 },
  'mixtral-8x7b': { prompt: 0.45, completion: 0.7 },
  'mistral-large-2402': { prompt: 4.0, completion: 12.0 },
  'mistral-large-2407': { prompt: 3.0, completion: 9.0 },
  'command-text': { prompt: 1.5, completion: 2.0 },
  'command-light': { prompt: 0.3, completion: 0.6 },
  'j2-mid': { prompt: 12.5, completion: 12.5 },
  'j2-ultra': { prompt: 18.8, completion: 18.8 },
  'jamba-instruct': { prompt: 0.5, completion: 0.7 },
  'titan-text-lite': { prompt: 0.15, completion: 0.2 },
  'titan-text-express': { prompt: 0.2, completion: 0.6 },
  'titan-text-premier': { prompt: 0.5, completion: 1.5 },
  'nova-micro': { prompt: 0.035, completion: 0.14 },
  'nova-lite': { prompt: 0.06, completion: 0.24 },
  'nova-pro': { prompt: 0.8, completion: 3.2 },
  'nova-premier': { prompt: 2.5, completion: 12.5 },
  'deepseek.r1': { prompt: 1.35, completion: 5.4 },
  'moonshot.kimi': { prompt: 0.6, completion: 2.5 },
  'moonshot.kimi-k2': { prompt: 0.6, completion: 2.5 },
  'moonshot.kimi-k2.5': { prompt: 0.6, completion: 3.0 },
  'moonshot.kimi-k2-thinking': { prompt: 0.6, completion: 2.5 },
  // v0.8.8 upstream: entradas novas (union; conferir provider-costs.yaml ao servir)
  'llama-4': { prompt: 0.1, completion: 0.3 },
  'llama4-scout': { prompt: 0.1, completion: 0.3 },
  'llama-4-scout': { prompt: 0.1, completion: 0.3 },
  'llama4-maverick': { prompt: 0.2, completion: 0.7 },
  'llama-4-maverick': { prompt: 0.2, completion: 0.7 },
  'nova-2-lite': { prompt: 0.3, completion: 2.5 },
  'moonshot.kimi-k3': { prompt: 3.0, completion: 15.0 },
  'moonshotai.kimi-k3': { prompt: 3.0, completion: 15.0 },
};

/**
 * Mapping of model token sizes to their respective multipliers for prompt and completion.
 * The rates are 1 USD per 1M tokens.
 */
export const tokenValues: Record<string, { prompt: number; completion: number }> = Object.assign(
  {
    '8k': { prompt: 30, completion: 60 },
    '32k': { prompt: 60, completion: 120 },
    '4k': { prompt: 1.5, completion: 2 },
    '16k': { prompt: 3, completion: 4 },
    'claude-': { prompt: 0.8, completion: 2.4 },
    deepseek: { prompt: 0.28, completion: 0.42 },
    command: { prompt: 0.38, completion: 0.38 },
    gemma: { prompt: 0.02, completion: 0.04 },
    gemini: { prompt: 0.5, completion: 1.5 },
    'gpt-oss': { prompt: 0.05, completion: 0.2 },
    'gpt-3.5-turbo-1106': { prompt: 1, completion: 2 },
    'gpt-3.5-turbo-0125': { prompt: 0.5, completion: 1.5 },
    'gpt-4-1106': { prompt: 10, completion: 30 },
    'gpt-4.1': { prompt: 2, completion: 8 },
    'gpt-4.1-nano': { prompt: 0.1, completion: 0.4 },
    'gpt-4.1-mini': { prompt: 0.4, completion: 1.6 },
    'gpt-4.5': { prompt: 75, completion: 150 },
    'gpt-4o': { prompt: 2.5, completion: 10 },
    'gpt-4o-2024-05-13': { prompt: 5, completion: 15 },
    'gpt-4o-mini': { prompt: 0.15, completion: 0.6 },
    'gpt-5': { prompt: 1.25, completion: 10 },
    'gpt-5.1': { prompt: 1.25, completion: 10 },
    'gpt-5.2': { prompt: 1.75, completion: 14 },
    'gpt-5.3': { prompt: 1.75, completion: 14 },
    'gpt-5.4': { prompt: 2.5, completion: 15 },
    // TODO: gpt-5.4-pro pricing not yet officially published — verify before release
    // Divergencia intencional: o upstream carrega 5/30, um placeholder pre-publicacao
    // que ele mesmo marcava como "verify before release". Corrigido em 5be92f203 a
    // partir da tabela oficial; bate com o padrao 12x das variantes pro (gpt-5.4 = 2.5/15).
    // Nao aceitar o valor do upstream em merges futuros sem nova verificacao.
    'gpt-5.4-pro': { prompt: 30, completion: 180 },
    'gpt-5-nano': { prompt: 0.05, completion: 0.4 },
    'chat-latest': { prompt: 5, completion: 30 },
    'gpt-5-chat-latest': { prompt: 1.25, completion: 10 },
    'gpt-5.1-chat-latest': { prompt: 1.25, completion: 10 },
    'gpt-5.2-chat-latest': { prompt: 1.75, completion: 14 },
    'gpt-5.3-chat-latest': { prompt: 1.75, completion: 14 },
    'gpt-5-mini': { prompt: 0.25, completion: 2 },
    'gpt-5-pro': { prompt: 15, completion: 120 },
    'gpt-5.2-pro': { prompt: 21, completion: 168 },
    o1: { prompt: 15, completion: 60 },
    'o1-mini': { prompt: 1.1, completion: 4.4 },
    'o1-preview': { prompt: 15, completion: 60 },
    o3: { prompt: 2, completion: 8 },
    'o3-mini': { prompt: 1.1, completion: 4.4 },
    'o4-mini': { prompt: 1.1, completion: 4.4 },
    'claude-instant': { prompt: 0.8, completion: 2.4 },
    'claude-2': { prompt: 8, completion: 24 },
    'claude-2.1': { prompt: 8, completion: 24 },
    'claude-3-haiku': { prompt: 0.25, completion: 1.25 },
    'claude-3-sonnet': { prompt: 3, completion: 15 },
    'claude-3-opus': { prompt: 15, completion: 75 },
    'claude-3-5-haiku': { prompt: 0.8, completion: 4 },
    'claude-3.5-haiku': { prompt: 0.8, completion: 4 },
    'claude-3-5-sonnet': { prompt: 3, completion: 15 },
    'claude-3.5-sonnet': { prompt: 3, completion: 15 },
    'claude-3-7-sonnet': { prompt: 3, completion: 15 },
    'claude-3.7-sonnet': { prompt: 3, completion: 15 },
    'claude-haiku-4-5': { prompt: 1, completion: 5 },
    'claude-opus-4': { prompt: 15, completion: 75 },
    'claude-opus-4-5': { prompt: 5, completion: 25 },
    'claude-opus-4-6': { prompt: 5, completion: 25 },
    'claude-opus-4-7': { prompt: 5, completion: 25 },
    'claude-opus-4-8': { prompt: 5, completion: 25 },
    'claude-sonnet-4': { prompt: 3, completion: 15 },
    'claude-sonnet-4-5': { prompt: 3, completion: 15 },
    'claude-sonnet-4-6': { prompt: 3, completion: 15 },
    'command-r': { prompt: 0.5, completion: 1.5 },
    'command-r-plus': { prompt: 3, completion: 15 },
    'command-text': { prompt: 1.5, completion: 2.0 },
    'deepseek-chat': { prompt: 0.28, completion: 0.42 },
    'deepseek-reasoner': { prompt: 0.28, completion: 0.42 },
    'deepseek-r1': { prompt: 0.4, completion: 2.0 },
    'deepseek-v3': { prompt: 0.2, completion: 0.8 },
    // The provider's CANONICAL name, added because nothing priced it. The API
    // lists only `deepseek-flash` and `deepseek-v4-pro` today; `deepseek-v4-flash`
    // still answers and is served by an alias — measured 2026-09-10, the response
    // comes back as model `deepseek-flash`. The ledger records the name REQUESTED,
    // so this path is not exercised today; a spec pointing at the canonical name
    // would have been, and it resolved to `deepseek-chat` at 0.28/0.42 —
    // 75% over on input, 34% under on output.
    // The 2026-09-11 merge that carried this block also closed a gap from the
    // previous round: this TS twin shipped the 0.2.11 homolog WITHOUT these
    // three deepseek keys — the direct endpoint's v4 models resolved to
    // defaultRate 6 on the lab, invisibly.
    'deepseek-flash': { prompt: 0.16005, completion: 0.6402 },
    'deepseek-v4-flash': { prompt: 0.16005, completion: 0.6402 },
    'deepseek-v4-pro': { prompt: 0.70422, completion: 2.11266 },
    'gemma-2': { prompt: 0.01, completion: 0.03 }, // Base pattern (using gemma-2-9b pricing)
    'gemma-3': { prompt: 0.02, completion: 0.04 }, // Base pattern (using gemma-3n-e4b pricing)
    'gemma-3-27b': { prompt: 0.09, completion: 0.16 },
    'gemini-1.5': { prompt: 2.5, completion: 10 },
    'gemini-1.5-flash': { prompt: 0.15, completion: 0.6 },
    'gemini-1.5-flash-8b': { prompt: 0.075, completion: 0.3 },
    'gemini-2.0': { prompt: 0.1, completion: 0.4 },
    'gemini-2.0-flash': { prompt: 0.1, completion: 0.4 },
    'gemini-2.0-flash-lite': { prompt: 0.075, completion: 0.3 },
    'gemini-2.5': { prompt: 0.3, completion: 2.5 },
    'gemini-2.5-flash': { prompt: 0.3, completion: 2.5 },
    'gemini-2.5-flash-lite': { prompt: 0.1, completion: 0.4 },
    'gemini-2.5-pro': { prompt: 1.25, completion: 10 },
    // Divergencia intencional: o upstream carrega 0.15 (tarifa antiga do gemini-1.5-flash).
    // Corrigido em 7a65d9513 a partir da tabela oficial.
    'gemini-2.5-flash-image': { prompt: 0.3, completion: 30 },
    'gemini-3': { prompt: 2, completion: 12 },
    'gemini-3-pro-image': { prompt: 2, completion: 120 },
    'gemini-3.1': { prompt: 2, completion: 12 },
    'gemini-3.1-flash-lite': { prompt: 0.25, completion: 1.5 },
    'gemini-3-flash': { prompt: 0.5, completion: 3 },
    // The id the fleet actually serves. Same rate as the key above, which it
    // contains — so this changes no bill today. It exists because inheritance
    // is not a decision: `gemini-3-flash` could be repriced tomorrow and take
    // the fleet's most used model with it, silently. 7,104 completions on J.A.
    // alone. Audio input is $1.00 against $0.50 for text, and tx.js has one
    // prompt rate per key, so audio prompts bill half — accepted, and the same
    // simplification every other multimodal key here makes.
    'gemini-3-flash-preview': { prompt: 0.5, completion: 3 },
    'gemini-3.1-flash-image': { prompt: 0.5, completion: 60 },
    'gemini-3.5-flash': { prompt: 1.5, completion: 9 },
    'gemini-3.5-flash-lite': { prompt: 0.3, completion: 2.5 },
    /* Google publishes these two with a DATED step, and the fleet was charging
     * the far side of it:
     *
     *     $0.75 / $3.75  through 2026-12-31
     *     $1.50 / $7.50  starting 2027-01-01
     *
     * 1.5/7.5 is the 2027 figure, applied since the models were added — every
     * call billed double. Measured on J.A.'s ledger 2026-09-03: 22 transactions,
     * 4 users, US$ 0.78 over. Small only because both are new; the rate is 2x.
     *
     * An earlier comment here argued the opposite — keep the 2027 figure,
     * because "there is no date-aware pricing and someone has to remember to
     * change it back". The premise was right and the conclusion was backwards:
     * a rate that is wrong for sixteen months to avoid being wrong later is
     * still wrong now, and "someone has to remember" is a test, not a comment.
     *
     * The figures here are the promo side. The 2027 side is `datedTokenValues`
     * below, which getMultiplier and getCacheMultiplier consult against the
     * clock — so an image built in December bills both sides of the step, and
     * nothing has to be converged at midnight on New Year's Eve.
     */
    'gemini-3.6-flash': { prompt: 0.75, completion: 3.75 },
    'gemini-3.7-flash': { prompt: 0.75, completion: 3.75 },
    // 3.8 Flash: mesma faixa da 3.7 na promo — dobra em 01/01/2027 junto
    // com a linha de custo; o degrau está em datedTokenValues, como nas duas acima.
    'gemini-3.8-flash': { prompt: 0.75, completion: 3.75 },
    // Gemini 4 on the direct google endpoint (labschat-ansible#549), from
    // ai.google.dev/gemini-api/docs/pricing, read 2026-11-23. Leaf keys only,
    // like the 3.x Flash keys above; provider-costs.yaml holds the source.
    // Carbon is the introductory side; it doubles on 2026-12-01 through
    // datedTokenValues, the same mechanism as the Flash step above.
    'gemini-4-carbon': { prompt: 2, completion: 10 },
    'gemini-4-hydrogen': { prompt: 1.5, completion: 7.5 },
    'gemini-4-neon': { prompt: 3, completion: 15 },
    /**
     * 3.5, 3.6 and 3.7 carry leaf keys only, unlike the generations above them
     * (gemini-2.0, gemini-2.5, gemini-3, gemini-3.1), and a base key would not
     * help: a future `gemini-3.6-flash-lite` is LONGER than `gemini-3.6-flash`,
     * so it takes the Flash rate — ~5x over — no matter what base exists. The
     * mitigation is the one applied to Sabiá below: price a sibling variant
     * before any tenant serves it.
     */

    'gemini-3.5-flash': { prompt: 1.5, completion: 9 },
    'gemini-pro-vision': { prompt: 0.5, completion: 1.5 },
    grok: { prompt: 2.0, completion: 10.0 },
    'grok-beta': { prompt: 5.0, completion: 15.0 },
    'grok-vision-beta': { prompt: 5.0, completion: 15.0 },
    'grok-2': { prompt: 2.0, completion: 10.0 },
    'grok-2-1212': { prompt: 2.0, completion: 10.0 },
    'grok-2-latest': { prompt: 2.0, completion: 10.0 },
    'grok-2-vision': { prompt: 2.0, completion: 10.0 },
    'grok-2-vision-1212': { prompt: 2.0, completion: 10.0 },
    'grok-2-vision-latest': { prompt: 2.0, completion: 10.0 },
    'grok-3': { prompt: 3.0, completion: 15.0 },
    'grok-3-fast': { prompt: 5.0, completion: 25.0 },
    'grok-3-mini': { prompt: 0.3, completion: 0.5 },
    'grok-3-mini-fast': { prompt: 0.6, completion: 4 },
    'grok-4': { prompt: 3.0, completion: 15.0 },
    'grok-4-fast': { prompt: 0.2, completion: 0.5 },
    'grok-4-1-fast': { prompt: 0.2, completion: 0.5 },
    'grok-code-fast': { prompt: 0.2, completion: 1.5 },
    codestral: { prompt: 0.3, completion: 0.9 },
    'ministral-3b': { prompt: 0.04, completion: 0.04 },
    'ministral-8b': { prompt: 0.1, completion: 0.1 },
    'mistral-nemo': { prompt: 0.15, completion: 0.15 },
    'mistral-saba': { prompt: 0.2, completion: 0.6 },
    'pixtral-large': { prompt: 2.0, completion: 6.0 },
    'mistral-large': { prompt: 2.0, completion: 6.0 },
    'mixtral-8x22b': { prompt: 0.65, completion: 0.65 },
    kimi: { prompt: 0.6, completion: 2.5 },
    moonshot: { prompt: 2.0, completion: 5.0 },
    'kimi-latest': { prompt: 0.2, completion: 2.0 },
    'kimi-k2': { prompt: 0.6, completion: 2.5 },
    'kimi-k2.5': { prompt: 0.6, completion: 3.0 },
    'kimi-k2-turbo': { prompt: 1.15, completion: 8.0 },
    'kimi-k2-turbo-preview': { prompt: 1.15, completion: 8.0 },
    'kimi-k2-0905': { prompt: 0.6, completion: 2.5 },
    'kimi-k2-0905-preview': { prompt: 0.6, completion: 2.5 },
    'kimi-k2-0711': { prompt: 0.6, completion: 2.5 },
    'kimi-k2-0711-preview': { prompt: 0.6, completion: 2.5 },
    'kimi-k2-thinking': { prompt: 0.6, completion: 2.5 },
    'kimi-k2-thinking-turbo': { prompt: 1.15, completion: 8.0 },
    'moonshot-v1': { prompt: 2.0, completion: 5.0 },
    'moonshot-v1-auto': { prompt: 2.0, completion: 5.0 },
    'moonshot-v1-8k': { prompt: 0.2, completion: 2.0 },
    'moonshot-v1-8k-vision': { prompt: 0.2, completion: 2.0 },
    'moonshot-v1-8k-vision-preview': { prompt: 0.2, completion: 2.0 },
    'moonshot-v1-32k': { prompt: 1.0, completion: 3.0 },
    'moonshot-v1-32k-vision': { prompt: 1.0, completion: 3.0 },
    'moonshot-v1-32k-vision-preview': { prompt: 1.0, completion: 3.0 },
    'moonshot-v1-128k': { prompt: 2.0, completion: 5.0 },
    'moonshot-v1-128k-vision': { prompt: 2.0, completion: 5.0 },
    'moonshot-v1-128k-vision-preview': { prompt: 2.0, completion: 5.0 },
    'gpt-oss:20b': { prompt: 0.05, completion: 0.2 },
    'gpt-oss-20b': { prompt: 0.05, completion: 0.2 },
    'gpt-oss:120b': { prompt: 0.15, completion: 0.6 },
    'gpt-oss-120b': { prompt: 0.15, completion: 0.6 },
    glm4: { prompt: 0.1, completion: 0.1 },
    'glm-4': { prompt: 0.1, completion: 0.1 },
    'glm-4-32b': { prompt: 0.1, completion: 0.1 },
    'glm-4.5': { prompt: 0.35, completion: 1.55 },
    'glm-4.5-air': { prompt: 0.14, completion: 0.86 },
    'glm-4.5v': { prompt: 0.6, completion: 1.8 },
    'glm-4.6': { prompt: 0.5, completion: 1.75 },
    qwen: { prompt: 0.08, completion: 0.33 },
    'qwen2.5': { prompt: 0.08, completion: 0.33 },
    'qwen-turbo': { prompt: 0.05, completion: 0.2 },
    'qwen-plus': { prompt: 0.4, completion: 1.2 },
    'qwen-max': { prompt: 1.6, completion: 6.4 },
    'qwq-32b': { prompt: 0.15, completion: 0.4 },
    qwen3: { prompt: 0.035, completion: 0.138 },
    'qwen3-8b': { prompt: 0.035, completion: 0.138 },
    'qwen3-14b': { prompt: 0.05, completion: 0.22 },
    'qwen3-30b-a3b': { prompt: 0.06, completion: 0.22 },
    'qwen3-32b': { prompt: 0.05, completion: 0.2 },
    'qwen3-235b-a22b': { prompt: 0.08, completion: 0.55 },
    'qwen3-vl-8b-thinking': { prompt: 0.18, completion: 2.1 },
    'qwen3-vl-8b-instruct': { prompt: 0.18, completion: 0.69 },
    'qwen3-vl-30b-a3b': { prompt: 0.29, completion: 1.0 },
    'qwen3-vl-235b-a22b': { prompt: 0.3, completion: 1.2 },
    'qwen3-max': { prompt: 1.2, completion: 6 },
    'qwen3-coder': { prompt: 0.22, completion: 0.95 },
    'qwen3-coder-30b-a3b': { prompt: 0.06, completion: 0.25 },
    'qwen3-coder-plus': { prompt: 1, completion: 5 },
    'qwen3-coder-flash': { prompt: 0.3, completion: 1.5 },
    'qwen3-next-80b-a3b': { prompt: 0.1, completion: 0.8 },
    // LabsChat: modelos que precificamos e o upstream ainda nao lista
    'claude-fable-5': { prompt: 10, completion: 50 },
    'claude-mythos-5': { prompt: 10, completion: 50 },
    'claude-opus-4-7': { prompt: 5, completion: 25 },
    'claude-opus-5': { prompt: 5, completion: 25 },
    // Claude 5 family. claude-sonnet-5's introductory 2/10 rate ran through
    // 2026-08-31. This table has no date-aware pricing, so it carries the
    // post-promo 3/15 permanently. Any tenant billed for claude-sonnet-5 on or
    // before 2026-08-31 was charged 3/15 by this table against a 2/10 invoice
    // from the provider — reconcile that window by hand; the table will not.
    // (The merge into the 0.8.5 base dropped this note; restored, because the
    // WHY of a dated rate is what someone needs when the date is behind them.)
    'claude-sonnet-5': { prompt: 3, completion: 15 },
    // deepseek-v4-flash/pro lived here too until the 2026-09-11 merge —
    // duplicates of the canonical entries above, and in JS the LAST key wins:
    // the stale 0.23474/0.70422 from the previous port was silently beating
    // the correct 0.16005/0.6402. Caught by the ported provider-cost spec.
    'gemini-2.5-computer-use': { prompt: 1.25, completion: 10 },
    'glm-5': { prompt: 1, completion: 3.2 },
    'gpt-5.4-mini': { prompt: 0.75, completion: 4.5 },
    'gpt-5.4-nano': { prompt: 0.2, completion: 1.25 },
    'gpt-5.5': { prompt: 5, completion: 30 },
    'gpt-5.5-pro': { prompt: 30, completion: 180 },
    // sensor smoke-prod, divergências medidas 2026-11-20 (#400): prompt only.
    'gpt-5.6-luna': { prompt: 0.5, completion: 1.2 },
    'gpt-5.6-sol': { prompt: 5, completion: 30 },
    // Chave exigida pela janela 1.05M da família no tokens.ts (rc2). Modelo
    // não servido no menu hoje; conferir o preço no provedor antes de servir.
    'gpt-5.6': { prompt: 4, completion: 20 },
    'gpt-5.6-terra': { prompt: 2, completion: 12 },
    'grok-4.20': { prompt: 1.25, completion: 2.5 },
    'grok-4.3': { prompt: 1.25, completion: 2.5 },
    'grok-build-0.1': { prompt: 1, completion: 2 },
    'llama3.3-70b-instruct': { prompt: 0.65, completion: 0.65 },
    minimax: { prompt: 0.3, completion: 1.2 },
    'minimax-m2.5': { prompt: 0.3, completion: 1.2 },
    'nvidia-nemotron-3-super-120b': { prompt: 0.3, completion: 0.65 },
    'o1-pro': { prompt: 150, completion: 600 },
    'o3-pro': { prompt: 20, completion: 80 },
    // Ported from the fork's 0.8.4 table, where these were added because the
    // fleet serves them and this base prices none of them. Without the port a
    // merge brings api/models/tx.js back as a file nothing reads, and every one
    // of these bills at the 6.00 defaultRate — on the base where tokenConfig
    // left the endpoint schema, so nothing exits the process to say so.
    'sabia-4': { prompt: 5 / 5.5, completion: 20 / 5.5 },
    'sabia-4-thinking': { prompt: 5 / 5.5, completion: 40 / 5.5 },
    /**
     * Maritaca AI (Sabiá) — the only provider here that prices in BRL:
     * R$5/R$20 (sabia-4), R$5/R$40 (sabia-4-thinking), R$1/R$4 (sabiazinho-4)
     * per 1M tokens. The fixed R$5.50/USD divisor is a commercial decision,
     * not an exchange-rate reading (owner, 2026-11-23, task #495): it sets the
     * price the customer pays for Sabiá and the Maritaca hosted tools, about
     * 8% over provider cost at the R$5.938 rate of 2026-11-20. Repinning it
     * to the quote would cut that price ~6.8% and the margin to ~0.6%. The
     * gap stays inside the ten-percent band in pricing/provider-costs.yaml.
     * The same divisor converts the hosted tool prices into whole credits.
     *
     * `sabia-4-thinking` needs its own key: it CONTAINS `sabia-4`, so without
     * it findMatchingPattern would bill the cheaper sibling's rate — half the
     * real completion cost. `sabiazinho-4` does not contain `sabia-4`.
     *
     * The `-br-sp` variants (São Paulo data residency, +30%) are priced here
     * too, though no tenant serves them yet. A comment asking a future
     * maintainer to remember is not a gate: the model list lives in the
     * out-of-repo Ansible inventory, where this file is invisible, so an
     * unpriced `-br-sp` would resolve to its base key and bill 30% light with
     * nothing in the UI or a healthcheck to show it. Three keys are cheaper
     * than that silence.
     */
    'sabiazinho-4': { prompt: 1 / 5.5, completion: 4 / 5.5 },
    'sabia-4-br-sp': { prompt: 6.5 / 5.5, completion: 26 / 5.5 },
    'sabia-4-thinking-br-sp': { prompt: 6.5 / 5.5, completion: 52 / 5.5 },
    'sabiazinho-4-br-sp': { prompt: 1.3 / 5.5, completion: 5.2 / 5.5 },

    /* --- Models served THROUGH OpenRouter -----------------------------------
     *
     * These are not duplicates of the vendor keys above them. OpenRouter is a
     * different seller of the same model and charges a different price — and
     * NOT reliably the lower one, which is what the first version of this
     * comment assumed. On v4-pro the DeepSeek API bills 0.70422 blended and
     * OpenRouter bills 0.95526, so here the aggregator is the dearer seller on
     * input. Read both, every time; the direction is not a rule.
     *
     * Copying a vendor price into an OpenRouter slot is the exact mistake this
     * block exists to end. It was made once already, in the LabsChat.Ai
     * tokenConfig, where `deepseek/deepseek-v4-pro` carried 1.74/3.48 —
     * byte-for-byte the direct-API figure — and overcharged by 67% for months.
     *
     * Since 2026-10-20 (owner's decision) a route bills its ORIGIN provider's
     * price as that provider lists it among the route's OpenRouter endpoints —
     * Z.AI for glm, Moonshot for kimi — not the cheapest reseller of the hour.
     * That is an OpenRouter figure, not a direct-API one, and the mistake above
     * stays a mistake.
     *
     * Every key here is prefixed with its OpenRouter author slug, so it is
     * always LONGER than the vendor key it contains and findMatchingPattern
     * resolves to it. Without them the fleet inherited a neighbour and billed:
     *
     *     z-ai/glm-5.3-flash          -> glm-5       +567% /  +540%
     *     z-ai/glm-5.3                -> glm-5         -29% /   -27% (under)
     *     moonshotai/kimi-k2.7-code   -> moonshot     +111% /   +25%
     *     deepseek/deepseek-v4-flash  -> deepseek-v4-flash  +78% / +256%
     *
     * Recomputed 2026-12-01, when the OpenRouter v4-flash was repriced to
     * 0.09/0.18; on 2026-10-20 kimi-k2.7-code and v4-flash had moved, and
     * on 2026-09-10 three of the four: the figures above are ratios between
     * two keys, so correcting either end changes them. A number in a comment
     * that describes a relation between two live values is stale the moment
     * one of them moves.
     *
     * The kimi one is not hypothetical: it billed 2.00/5.00 on LabsChat.Ai on
     * 2026-08-16 and 2026-08-26, when the hand-copied tokenConfig failed to
     * apply and the `moonshot` key took over.
     *
     * Figures read from https://openrouter.ai/api/v1/models on 2026-09-03, and
     * re-sourced per row on 2026-10-20 (pricing/provider-costs.yaml). They
     * MOVE — `deepseek/deepseek-v4-flash` went from 0.0809 to 0.0886 within
     * hours of the same day — so an image tag is a snapshot, not a source of
     * truth. Keeping them exact is the job of the rendered tokenConfig in the
     * inventory, and ultimately of reading `usage.cost` off the response.
     *
     * `openrouter/auto` is now priced, and the reasoning that kept it absent is
     * worth keeping because it still applies: it routes per request, the
     * catalog returns -1, and any fixed number is a guess. Three things
     * settled it.
     *
     * The alternative was NOT "no price": with no key it falls to defaultRate
     * 6.00, which is a guess too, and a worse one — measured against the models
     * auto plausibly reaches, 6.00 is between 4x and 21x. And it truncated:
     * the sync spec in packages/api binds price to context window, so an
     * unpriced model has no
     * window and initialize.ts capped a 2M-token router at 18000.
     *
     * The number is the OpenRouter price of `deepseek/deepseek-v4-pro`, which
     * is the model the previous estimate tracked — the hand-written tokenConfig
     * on LabsChat.Ai billed 1.74/3.48, that model's price when it was written.
     * The proxy is unchanged; it is refreshed to what the proxy costs today.
     * Note that upstream picks 10.00/30.00 for the same problem, hardcoded in
     * packages/api/src/utils/tokens.ts when it builds a tokenConfig from the
     * catalog — a ceiling rather than an estimate.
     *
     * This is an ESTIMATE and it is not exact by construction. Review it when
     * `usage.cost` off the response lands, which is the only honest fix, or by
     * 2026-12-01, whichever comes first.
     *
     * ⚠ And like every rate here, it decides nothing for a tenant whose
     * endpoint declares a tokenConfig — see the header of this file. That
     * matters more for auto than for the rest: LabsChat.Ai is the tenant that
     * serves it AND the tenant that still carries a hand-written card.
     */
    'openrouter/auto': { prompt: 0.95526, completion: 1.91052 },
    // ⚠ Like every rate here, this one decides nothing for a tenant whose
    // endpoint declares a tokenConfig — see the header of this file. It matters
    // more for auto than the rest: LabsChat.Ai is the tenant that serves it
    // AND the tenant that still carries a hand-written card.
    'deepseek/deepseek-v4-flash': { prompt: 0.09, completion: 0.18 },
    // Wins over the key above for the alias; source and history in pricing/provider-costs.yaml.
    '~deepseek/deepseek-v4-flash-latest': { prompt: 0.0456, completion: 0.27 },
    'deepseek/deepseek-v4-pro': { prompt: 0.95526, completion: 1.91052 },
    // The origin provider's price (Z.AI), not the catalogue's top line: that
    // line is whichever endpoint is cheapest at the moment and moves with it.
    // This key carried glm-5.1's 0.966/3.036, then a 0.28/0.88 catalogue read
    // that no endpoint lists any more — both under what Z.AI bills.
    'z-ai/glm-5.2': { prompt: 1.4, completion: 4.4 },
    'z-ai/glm-5.3': { prompt: 1.4, completion: 4.4 },
    'z-ai/glm-5.3-flash': { prompt: 0.15, completion: 0.5 },
    'moonshotai/kimi-k2.6': { prompt: 0.95, completion: 4.0 },
    // Moonshot's price, the origin provider; 0.71/3.5 was CoreWeave's.
    'moonshotai/kimi-k2.7-code': { prompt: 0.95, completion: 4.0 },
    // The K2 series retires by the end of December 2026 (platform.kimi.ai).
    // Moonshot's own OpenRouter endpoint, the origin price, read 2026-11-14.
    // Without this key the id CONTAINS `kimi-k3` and bills 3.00/15.00.
    'moonshotai/kimi-k3.1-pro': { prompt: 2.0, completion: 10.0 },
    'minimax/minimax-m3': { prompt: 0.3, completion: 1.2 },
    // Two Qwen the LabsChat.Ai endpoint serves without putting them in the
    // menu — found by diffing the live models.default against the render, not
    // by reading anything. Both resolved to `qwen3` at 0.035/0.138 and the
    // house ate the difference: qwen3.7-max really costs 1.475/4.425, a 97%
    // undercharge, 42x on the input side. The mirror image of the OpenRouter
    // overcharges above, and the reason this table is worth having at all.
    'qwen/qwen3.7-plus': { prompt: 0.32, completion: 1.28 },
    'qwen/qwen3.7-max': { prompt: 1.475, completion: 4.425 },
    // OpenRouter list price, read 2026-11-23, no margin (labschat-ansible#549).
    // Without it the id falls back to the bare `qwen` key at 0.08/0.33.
    'qwen/qwen4-max': { prompt: 1.425, completion: 4.275 },
    // Requesty route rates measured 2026-11-20 (#400); pricing/provider-costs.yaml.
    'vertex/gemini-4-argon@eu': { prompt: 2.31, completion: 11.55 },
    'tensorx/qwen3.8': { prompt: 2.625, completion: 6.3 },
    // v0.8.8 upstream: entradas novas (union; conferir provider-costs.yaml ao servir)
    'gpt-6-astra': { prompt: 10, completion: 50 },
    musespark: { prompt: 1.25, completion: 4.25 },
    'gpt-6-sol': { prompt: 2, completion: 10 },
    'gpt-6-luna': { prompt: 0.1, completion: 0.5 },
    // OpenAI's listed replacements for gpt-5 (sol) and gpt-5-mini (terra), both
    // shut down on 2026-12-11 (developers.openai.com/api/docs/deprecations,
    // 2026-11-14). Priced on their own because the point-release fallback would
    // land on gpt-6-sol, whose cache read is twice gpt-6.1-sol's, and gpt-6-terra
    // does not exist. Long context in premiumTokenValues.
    'gpt-6.1-sol': { prompt: 2, completion: 10 },
    'gpt-6.1-terra': { prompt: 1, completion: 5 },
    'claude-opus-5-5': { prompt: 4, completion: 20 },
    'claude-opus-5.5': { prompt: 4, completion: 20 },
    'claude-fable-5-1': { prompt: 10, completion: 50 },
    'claude-mythos-5-1': { prompt: 10, completion: 50 },
    'claude-sonnet-5-5': { prompt: 3, completion: 15 },
    'claude-sonnet-5.5': { prompt: 3, completion: 15 },
    // Prompts up to 100k tokens; above that the whole request bills 5x, from
    // premiumTokenValues (platform.claude.com/docs/en/about-claude/pricing,
    // 2026-11-14). Its tokenizer counts ~30% more tokens than Haiku 4.5's.
    'claude-haiku-5-5': { prompt: 0.1, completion: 0.5 },
    'claude-haiku-5.5': { prompt: 0.1, completion: 0.5 },
    'command-a': { prompt: 2.5, completion: 10.0 },
    'grok-4.5': { prompt: 2.0, completion: 6.0 },
    'grok-4-5': { prompt: 2.0, completion: 6.0 },
    'grok-4.6': { prompt: 2.0, completion: 6.0 },
    'grok-4-6': { prompt: 2.0, completion: 6.0 },
    'grok-4.7': { prompt: 2.0, completion: 6.0 },
    'grok-4-7': { prompt: 2.0, completion: 6.0 },
    'mistral-medium': { prompt: 1.5, completion: 7.5 },
    'ministral-8b-2512': { prompt: 0.15, completion: 0.15 },
    'ministral-14b-2512': { prompt: 0.2, completion: 0.2 },
    'kimi-k3': { prompt: 3.0, completion: 15.0 },
    'glm-4.7': { prompt: 0.6, completion: 2.2 },
    'glm-4.7-flash': { prompt: 0.06, completion: 0.4 },
    'glm-5.1': { prompt: 1.4, completion: 4.4 },
    'glm-5.2': { prompt: 1.4, completion: 4.4 },
    'glm-5.3': { prompt: 1.4, completion: 4.4 },
    'minimax-m1': { prompt: 0.55, completion: 2.2 },
    'minimax-m2': { prompt: 0.3, completion: 1.2 },
    'minimax-m2.7': { prompt: 0.3, completion: 1.2 },
    'minimax-m3': { prompt: 0.3, completion: 1.2 },
    'qwen3-coder-next': { prompt: 0.12, completion: 0.8 },
    'muse-spark': { prompt: 1.25, completion: 4.25 },
    'muse-spark-1.1': { prompt: 1.25, completion: 4.25 },
    'muse-spark-1.2': { prompt: 1.25, completion: 4.25 },
    'muse-glimmer': { prompt: 0.3, completion: 1.2 },
    'muse-glimmer-30b': { prompt: 0.3, completion: 1.2 },
  },
  bedrockValues,
);

/**
 * Mapping of model token sizes to their respective multipliers for cached input, read and write.
 * The rates are 1 USD per 1M tokens.
 */
// `write` is OPTIONAL, and that is load-bearing rather than lax. `gemini-2.5-pro`
// carries a read rate and no write one, deliberately: getCacheMultiplier returns
// null for a missing side, and null falls through to inputMultiplier — which for
// the write side IS the right number, tier-aware because getMultiplier is.
// Writing 1.25 there would flatten a correct rate into a 2x undercharge. The
// fork reasons this out at length in api/models/tx.js; the type had to widen for
// the entry to survive the port intact.
export const cacheTokenValues: Record<string, { write?: number; read: number }> = {
  // LabsChat: cache dos modelos que precificamos
  'claude-fable-5': { write: 12.5, read: 1 },
  'claude-mythos-5': { write: 12.5, read: 1 },
  'claude-opus-4-7': { write: 6.25, read: 0.5 },
  'claude-opus-5': { write: 6.25, read: 0.5 },
  'claude-sonnet-5': { write: 3.75, read: 0.3 },
  'deepseek-v4-flash': { write: 0.23474, read: 0.007469 },
  'deepseek-v4-pro': { write: 0.70422, read: 0.023474 },
  'gemini-3-flash': { write: 0.5, read: 0.05 },
  'gemini-3.5-flash': { write: 1.5, read: 0.15 },
  'gpt-5.4-mini': { write: 0.75, read: 0.075 },
  'gpt-5.4-nano': { write: 0.2, read: 0.02 },
  'gpt-5.5': { write: 5, read: 0.5 },
  'gpt-5.6-luna': { write: 0.25, read: 0.02 },
  'gpt-5.6-sol': { write: 5, read: 0.5 },
  'gpt-5.6-terra': { write: 2.5, read: 0.2 },
  'claude-3.7-sonnet': { write: 3.75, read: 0.3 },
  'claude-3-7-sonnet': { write: 3.75, read: 0.3 },
  'claude-3.5-sonnet': { write: 3.75, read: 0.3 },
  'claude-3-5-sonnet': { write: 3.75, read: 0.3 },
  'claude-3.5-haiku': { write: 1, read: 0.08 },
  'claude-3-5-haiku': { write: 1, read: 0.08 },
  'claude-3-haiku': { write: 0.3, read: 0.03 },
  'claude-haiku-4-5': { write: 1.25, read: 0.1 },
  'claude-sonnet-4': { write: 3.75, read: 0.3 },
  'claude-sonnet-4-5': { write: 3.75, read: 0.3 },
  'claude-sonnet-4-6': { write: 3.75, read: 0.3 },
  'claude-opus-4': { write: 18.75, read: 1.5 },
  'claude-opus-4-5': { write: 6.25, read: 0.5 },
  'claude-opus-4-6': { write: 6.25, read: 0.5 },
  'claude-opus-4-7': { write: 6.25, read: 0.5 },
  'claude-opus-4-8': { write: 6.25, read: 0.5 },
  'gpt-4o': { write: 2.5, read: 1.25 },
  'gpt-4o-mini': { write: 0.15, read: 0.075 },
  'gpt-4.1': { write: 2, read: 0.5 },
  'gpt-4.1-mini': { write: 0.4, read: 0.1 },
  'gpt-4.1-nano': { write: 0.1, read: 0.025 },
  'gpt-5': { write: 1.25, read: 0.125 },
  'gpt-5.1': { write: 1.25, read: 0.125 },
  'gpt-5.2': { write: 1.75, read: 0.175 },
  'gpt-5.3': { write: 1.75, read: 0.175 },
  'gpt-5.4': { write: 2.5, read: 0.25 },
  'gpt-5-mini': { write: 0.25, read: 0.025 },
  'gpt-5-nano': { write: 0.05, read: 0.005 },
  o1: { write: 15, read: 7.5 },
  'o1-mini': { write: 1.1, read: 0.55 },
  'o1-preview': { write: 15, read: 7.5 },
  o3: { write: 2, read: 0.5 },
  'o3-mini': { write: 1.1, read: 0.275 },
  'o4-mini': { write: 1.1, read: 0.275 },
  deepseek: { write: 0.28, read: 0.028 },
  'deepseek-chat': { write: 0.28, read: 0.028 },
  'deepseek-reasoner': { write: 0.28, read: 0.028 },
  'deepseek-flash': { write: 0.16005, read: 0.003201 },
  'deepseek-v4-flash': { write: 0.16005, read: 0.003201 },
  'deepseek-v4-pro': { write: 0.70422, read: 0.023474 },

  /* --- Cache rates for the models served THROUGH OpenRouter ----------------
   *
   * Every key in tokenValues needs a twin here or cached prompt tokens bill the
   * FULL input rate: getCacheMultiplier returns null on a miss and
   * Transaction.js falls back to inputMultiplier. It does not inherit the
   * neighbour, which is why adding a price key without a cache key makes the
   * cheap path expensive — deepseek/deepseek-v4-pro would go from 0.079605 to
   * 0.95526, twelve times.
   *
   * GLM, Kimi and MiniMax were already missing a twin before these keys
   * existed — `glm-5` and `moonshot` carry no cache entry either — so they were
   * billing full rate on cache reads all along. Fixed here too.
   *
   * `read` from the catalog's input_cache_read, re-read on 2026-09-09; since
   * 2026-10-20 glm and kimi carry the origin provider's cached-input price.
   *
   * `write` is the input rate for most, because most routes publish no
   * separate write price — but TWO do, and the earlier version of this comment
   * generalised from the majority and told the next reader not to look:
   * qwen3.7-plus at 0.40 and qwen3.7-max at 1.84375, both above their input
   * rate. Those two carry the published figure; the rest keep the convention.
   */
  // Same proxy as the price above it: `deepseek/deepseek-v4-pro`. Accepting the
  // proxy for prompt and completion and refusing it here would bill cached
  // tokens at the full input rate through the fallback — 12x — which the
  // policy this change follows says earns nothing. read 0.079605: what the
  // inventory bills for or-auto (owner's decision D22).
  'openrouter/auto': { write: 0.95526, read: 0.079605 },
  'deepseek/deepseek-v4-flash': { write: 0.09, read: 0.018 },
  // Source and history in pricing/provider-costs.yaml.
  '~deepseek/deepseek-v4-flash-latest': { write: 0.0456, read: 0.035 },
  // Off the menu since 2026-11-28 (D27: only DeepSeek's direct route is served),
  // which voided the 0.20 of D5; kept as the or-auto proxy target and fallback,
  // at the proxy's 0.079605. Source in provider-costs.yaml.
  'deepseek/deepseek-v4-pro': { write: 0.95526, read: 0.079605 },
  'z-ai/glm-5.2': { write: 1.4, read: 0.26 },
  // read 0.26, not 0.14. The old value was exactly 10% of the input rate,
  // which is this file's convention for a route that publishes none — but this
  // one publishes 0.26, so the convention was applied where a number existed.
  // Undercharged cached reads by 46%, and the fixture carried the same 0.14,
  // so the test confirmed the table against itself.
  'z-ai/glm-5.3': { write: 1.4, read: 0.26 },
  'z-ai/glm-5.3-flash': { write: 0.15, read: 0.03 },
  'moonshotai/kimi-k2.6': { write: 0.95, read: 0.16 },
  'moonshotai/kimi-k2.7-code': { write: 0.95, read: 0.19 },
  'moonshotai/kimi-k3.1-pro': { write: 2.0, read: 0.2 },
  'minimax/minimax-m3': { write: 0.3, read: 0.06 },
  'qwen/qwen3.7-plus': { write: 0.4, read: 0.064 },
  'qwen/qwen3.7-max': { write: 1.84375, read: 0.295 },
  // Published write above the input rate, like the two qwen3.7 above.
  'qwen/qwen4-max': { write: 1.78125, read: 0.07125 },
  // Gestao/2026-11-10-auditoria-precos.md, Requesty rows (#400).
  // Argon has no measured write tariff: retain full-input billing via fallback.
  'vertex/gemini-4-argon@eu': { read: 0.1155 },
  'tensorx/qwen3.8': { write: 2.625, read: 0.6615 },

  /* --- Gemini 2.5 and Grok: cache twins that were never written -------------
   *
   * Not a regression from the OpenRouter work — these five never had an entry,
   * so every cached prompt token on them has been billing the full input rate
   * since they were added. The fleet serves all five.
   *
   * Gemini figures from ai.google.dev/gemini-api/docs/pricing, 2026-09-03
   * (context caching, text tier). Grok from the xAI API itself —
   * GET /v1/language-models returns cached_prompt_text_token_price, in
   * hundredths of a cent per 1M tokens: 2000 -> 0.20.
   */
  'gemini-2.5-flash': { write: 0.3, read: 0.03 },
  'gemini-2.5-flash-lite': { write: 0.1, read: 0.01 },
  // `read` only, and the missing `write` is the entry, not an oversight.
  //
  // getCacheMultiplier has no premium path — it is never given inputTokenCount —
  // so any number written here is flat, while Google steps this model at 200k.
  // The two sides need opposite treatment because their fallbacks differ:
  //
  //   read   a miss falls through to inputMultiplier and bills 2.5, against
  //          Google's 0.25. Writing 0.125 fixes a 10-20x overcharge and costs a
  //          2x undercharge above the threshold. Worth it.
  //   write  a miss falls through to the same inputMultiplier — and there that
  //          IS the right number, 1.25 below the step and 2.5 above, tier-aware
  //          because getMultiplier is. Writing 1.25 would flatten a correct
  //          rate into a 2x undercharge.
  //
  // So the fallback is the feature on one side and the bug on the other. Pinned
  // both ways in __fixtures__/fleetPricing.fixture.ts: the read gap under cacheDoesNotTier,
  // the write absence under cacheFallsBackOnPurpose.
  'gemini-2.5-pro': { read: 0.125 },
  // `write` DELIBERADAMENTE ausente, como no gemini-2.5-pro: com ele
  // declarado, Transaction.js nunca cai no multiplicador de entrada, que é o
  // único ciente do degrau — e a criação de cache de um pedido de 250k ficava
  // em 1.25 em vez de 2.50. A xAI não publica preço separado de escrita, então
  // a queda para a entrada é o número certo dos dois lados do degrau.
  'grok-4.3': { read: 0.2 },
  // `write` DELIBERADAMENTE ausente, como no gemini-2.5-pro: com ele
  // declarado, Transaction.js nunca cai no multiplicador de entrada, que é o
  // único ciente do degrau — e a criação de cache de um pedido de 250k ficava
  // em 1.25 em vez de 2.50. A xAI não publica preço separado de escrita, então
  // a queda para a entrada é o número certo dos dois lados do degrau.
  'grok-4.20': { read: 0.2 },
  // Moonshot/Kimi models - cache hit: $0.15/1M (k2) or $0.10/1M (k2.5), cache miss: $0.60/1M
  kimi: { write: 0.6, read: 0.15 },
  'kimi-k2': { write: 0.6, read: 0.15 },
  'kimi-k2.5': { write: 0.6, read: 0.1 },
  'kimi-k2-turbo': { write: 1.15, read: 0.15 },
  'kimi-k2-turbo-preview': { write: 1.15, read: 0.15 },
  'kimi-k2-0905': { write: 0.6, read: 0.15 },
  'kimi-k2-0905-preview': { write: 0.6, read: 0.15 },
  'kimi-k2-0711': { write: 0.6, read: 0.15 },
  'kimi-k2-0711-preview': { write: 0.6, read: 0.15 },
  'kimi-k2-thinking': { write: 0.6, read: 0.15 },
  'kimi-k2-thinking-turbo': { write: 1.15, read: 0.15 },

  // Gemini 3 Flash - cache write: $0.50/1M (input rate), cache read: $0.05/1M
  // Pairs with the tokenValues key added alongside it. A key in tokenValues
  // with no twin here does NOT fall back to the neighbour it used to inherit:
  // getCacheMultiplier returns null and Transaction.js bills the full input
  // rate instead — 0.5 against 0.05, ten times, on cached prompt tokens.
  'gemini-3-flash-preview': { write: 0.5, read: 0.05 },
  // Gemini 3.1 Pro - cache write: $2.00/1M, cache read: $0.20/1M
  'gemini-3.1': { write: 2, read: 0.2 },
  // Gemini 3.1 Flash-Lite - cache write: $0.25/1M, cache read: $0.025/1M
  'gemini-3.1-flash-lite': { write: 0.25, read: 0.025 },
  // Ported from the fork's 0.8.4 table. A priced model with no twin here bills
  // every cached read at the full input rate — the model looks correct and the
  // invoice is not. Five of these were already priced on this base and had lost
  // only the twin, which is why the parity suite checks the pair rather than
  // the price.
  // READ ONLY, and the missing `write` is the entry. getCacheMultiplier has no
  // premium path, so anything written here is flat while Google steps this model
  // at 200k. On the read side a miss falls through to inputMultiplier and bills
  // 2.5 against Google's 0.25 — writing 0.125 fixes a 10-20x overcharge at the
  // cost of a 2x undercharge above the step, which is worth it. On the write
  // side the same fallback IS correct, tier-aware because getMultiplier is, so
  // writing 1.25 would flatten it into a 2x undercharge. The fallback is the
  // feature on one side and the bug on the other.
  'gemini-3.5-flash-lite': { write: 0.3, read: 0.03 },
  // Gemini 3.5 Flash - cache write: $1.50/1M (input rate), cache read: $0.15/1M
  // Gemini 3.5 Flash-Lite - cache write: $0.30/1M (input rate), cache read: $0.03/1M
  // Gemini 3.6 / 3.7 / 3.8 Flash - cache write at the input rate (see tokenValues),
  // cache read on the same DATED step as the token rates: $0.075 through
  // 2026-12-31, $0.15 after. The figures here are the promo side and stay so;
  // both halves of the 2027 side live in datedTokenValues, which the cache
  // lookup reads too. Editing these to 0.15 would bill December's reads double.
  'gemini-3.6-flash': { write: 0.75, read: 0.075 },
  'gemini-3.7-flash': { write: 0.75, read: 0.075 },
  'gemini-3.8-flash': { write: 0.75, read: 0.075 },
  // Gemini 4: implicit caching only. read is the published context-caching
  // price; write keeps the input rate, the convention of the 3.x Flash rows.
  'gemini-4-carbon': { write: 2, read: 0.1 },
  'gemini-4-hydrogen': { write: 1.5, read: 0.075 },
  'gemini-4-neon': { write: 3, read: 0.15 },
  // Gemini 3.5 Flash - cache write: $1.50/1M, cache read: $0.15/1M
  'gemini-3.5-flash': { write: 1.5, read: 0.15 },
  // v0.8.8 upstream: entradas novas (union; conferir provider-costs.yaml ao servir)
  'claude-sonnet-5-5': { write: 3.75, read: 0.3 },
  'claude-sonnet-5.5': { write: 3.75, read: 0.3 },
  // 5-minute write; the 1-hour write (0.20) has no column here.
  'claude-haiku-5-5': { write: 0.125, read: 0.01 },
  'claude-haiku-5.5': { write: 0.125, read: 0.01 },
  'claude-opus-5-5': { write: 5, read: 0.2 },
  'claude-opus-5.5': { write: 5, read: 0.2 },
  'claude-fable-5-1': { write: 12.5, read: 0.25 },
  'claude-mythos-5-1': { write: 12.5, read: 0.25 },
  'gpt-5.6': { write: 5, read: 0.4 },
  'gpt-6-astra': { write: 12.5, read: 1 },
  'gpt-6-sol': { write: 2.5, read: 0.2 },
  'gpt-6-luna': { write: 0.125, read: 0.01 },
  // 30-minute write, as for the rest of the family.
  'gpt-6.1-sol': { write: 2.5, read: 0.1 },
  'gpt-6.1-terra': { write: 1.25, read: 0.05 },
  'chat-latest': { write: 5, read: 0.5 },
  'gpt-5-chat-latest': { write: 1.25, read: 0.125 },
  'gpt-5.1-chat-latest': { write: 1.25, read: 0.125 },
  'gpt-5.2-chat-latest': { write: 1.75, read: 0.175 },
  'gpt-5.3-chat-latest': { write: 1.75, read: 0.175 },
  'grok-4.7': { write: 2, read: 0.5 },
  'grok-4-7': { write: 2, read: 0.5 },
};

/**
 * Premium (tiered) pricing for models whose rates change based on prompt size.
 */
export const premiumTokenValues: Record<
  string,
  { threshold: number; prompt: number; completion: number }
> = {
  // xAI cobra em degrau a partir de 200k tokens de prompt, e nenhuma entrada
  // existia aqui: acima do limite o grok cobrava 1.25/2.5 achatado, metade do
  // que o provedor fatura. Medido contra docs.x.ai em 2026-09-10.
  'grok-4.3': { threshold: 200000, prompt: 2.5, completion: 5 },
  'grok-4.20': { threshold: 200000, prompt: 2.5, completion: 5 },
  'gemini-2.5-computer-use': { threshold: 200000, prompt: 2.5, completion: 15 },
  'gemini-2.5-pro': { threshold: 200000, prompt: 2.5, completion: 15 },
  'gpt-5.5': { threshold: 272000, prompt: 10, completion: 45 },
  'gemini-3.1': { threshold: 200000, prompt: 4, completion: 18 },
  // The OpenRouter catalog publishes a tiered override for this route at
  // min_prompt_tokens 256000 — 0.96/3.84, cache read 0.192, cache write 1.2,
  // read on 2026-09-10. The threshold is 255999, one UNDER the boundary,
  // because getPremiumRate steps on inputTokenCount > threshold while the
  // provider steps on >= 256000; one token less keeps the two boundaries on
  // the same request. The flat cache twins above the step are declared in
  // pricing/provider-costs.yaml premium_tier and pinned in PREMIUM_TIERS.
  'qwen/qwen3.7-plus': { threshold: 255999, prompt: 0.96, completion: 3.84 },
  // v0.8.8 upstream: entradas novas (union; conferir provider-costs.yaml ao servir)
  'gpt-5.4': { threshold: 272000, prompt: 5, completion: 22.5 },
  'gpt-5.4-pro': { threshold: 272000, prompt: 60, completion: 270 },
  'gpt-5.5-pro': { threshold: 272000, prompt: 60, completion: 270 },
  'gpt-5.6': { threshold: 272000, prompt: 8, completion: 30 },
  'gpt-5.6-terra': { threshold: 272000, prompt: 4, completion: 18 },
  'gpt-5.6-luna': { threshold: 272000, prompt: 0.4, completion: 1.8 },
  'gpt-6-astra': { threshold: 272000, prompt: 20, completion: 75 },
  'gpt-6-sol': { threshold: 272000, prompt: 4, completion: 15 },
  'gpt-6-luna': { threshold: 272000, prompt: 0.2, completion: 0.75 },
  'gpt-6.1-sol': { threshold: 272000, prompt: 4, completion: 15 },
  'gpt-6.1-terra': { threshold: 272000, prompt: 2, completion: 7.5 },
  // "Over 100,000 tokens", counting cache reads and writes in the prompt.
  'claude-haiku-5-5': { threshold: 100000, prompt: 0.5, completion: 2.5 },
  'claude-haiku-5.5': { threshold: 100000, prompt: 0.5, completion: 2.5 },
  'grok-4.5': { threshold: 200000, prompt: 4, completion: 12 },
  'grok-4-5': { threshold: 200000, prompt: 4, completion: 12 },
  'grok-4.6': { threshold: 200000, prompt: 4, completion: 12 },
  'grok-4-6': { threshold: 200000, prompt: 4, completion: 12 },
  'grok-4.7': { threshold: 199999, prompt: 4, completion: 12 },
  'grok-4-7': { threshold: 199999, prompt: 4, completion: 12 },
};

export const premiumCacheTokenValues: Record<
  string,
  { threshold: number; write: number; read: number }
> = {
  'gpt-5.4': { threshold: 272000, write: 5, read: 0.5 },
  'gpt-5.5': { threshold: 272000, write: 10, read: 1 },
  'gpt-5.6': { threshold: 272000, write: 10, read: 0.8 },
  'gpt-5.6-terra': { threshold: 272000, write: 5, read: 0.4 },
  'gpt-5.6-luna': { threshold: 272000, write: 0.5, read: 0.04 },
  'gpt-6-astra': { threshold: 272000, write: 25, read: 2 },
  'gpt-6-sol': { threshold: 272000, write: 5, read: 0.4 },
  'gpt-6-luna': { threshold: 272000, write: 0.25, read: 0.02 },
  'gpt-6.1-sol': { threshold: 272000, write: 5, read: 0.2 },
  'gpt-6.1-terra': { threshold: 272000, write: 2.5, read: 0.1 },
  'claude-haiku-5-5': { threshold: 100000, write: 0.625, read: 0.05 },
  'claude-haiku-5.5': { threshold: 100000, write: 0.625, read: 0.05 },
  'grok-4.7': { threshold: 199999, write: 4, read: 1 },
  'grok-4-7': { threshold: 199999, write: 4, read: 1 },
};

/** A base rate a provider has published ahead of time, in force from `from` on. */
export interface DatedTokenValue {
  /** ISO 8601 with the provider's offset; the step applies at and after this instant. */
  from: string;
  prompt: number;
  completion: number;
  write: number;
  read: number;
}

/**
 * Base rates with a published start date, read by getMultiplier and
 * getCacheMultiplier against their `at` (the clock, unless a caller repricing
 * history passes the transaction's own instant). The latest step whose `from`
 * has passed replaces the tokenValues and cacheTokenValues entry of the same
 * key. A premium tier would still win over it, so a dated model may not carry
 * one until steps learn to move the tier too; the fleet spec enforces that.
 *
 * It exists so a dated price change ships in an ordinary release. Without it,
 * the new figure could only be right from the moment it was converged, and
 * every hour between the step and the converge billed the old one.
 *
 * Steps carry both cache halves on purpose: a step that moved tokenValues and
 * left cacheTokenValues on the old rate would undercharge cached reads for
 * good. __fixtures__/fleetPricing.fixture.ts DATED_RATES pins each entry.
 */
const geminiFlashStandard2027: DatedTokenValue = {
  // Vertex AI pricing (cloud.google.com/vertex-ai/generative-ai/pricing,
  // 2026-11-14): introductory 0.75/3.75 through 2026-12-31, standard 1.50/7.50
  // and cache read 0.15 from 2027-01-01. Google bills on Pacific time.
  from: '2027-01-01T00:00:00-08:00',
  prompt: 1.5,
  completion: 7.5,
  write: 1.5,
  read: 0.15,
};

const geminiCarbonStandard: DatedTokenValue = {
  // ai.google.dev/gemini-api/docs/pricing, read 2026-11-23: introductory
  // 2/10 and cache 0.10 through 2026-11-30, then 4/20 and 0.20. Pacific time,
  // like the Flash step above.
  from: '2026-12-01T00:00:00-08:00',
  prompt: 4,
  completion: 20,
  write: 4,
  read: 0.2,
};

export const datedTokenValues: Record<string, DatedTokenValue[]> = {
  'gemini-3.6-flash': [geminiFlashStandard2027],
  'gemini-3.7-flash': [geminiFlashStandard2027],
  'gemini-3.8-flash': [geminiFlashStandard2027],
  'gemini-4-carbon': [geminiCarbonStandard],
};

export function createTxMethods(
  _mongoose: typeof import('mongoose'),
  txDeps: TxDeps,
): {
  tokenValues: Record<
    string,
    {
      prompt: number;
      completion: number;
    }
  >;
  premiumTokenValues: Record<
    string,
    {
      threshold: number;
      prompt: number;
      completion: number;
    }
  >;
  getValueKey: (model: string, endpoint?: string) => string | undefined;
  getMultiplier: ({
    model,
    valueKey,
    endpoint,
    tokenType,
    inputTokenCount,
    endpointTokenConfig,
    at,
  }: {
    model?: string;
    valueKey?: string;
    endpoint?: string;
    tokenType?: 'prompt' | 'completion';
    inputTokenCount?: number;
    endpointTokenConfig?: Record<string, Record<string, number>>;
    /** When the usage happened, for `datedTokenValues`; defaults to now. Pass a stored transaction's `createdAt` when repricing history. */
    at?: number;
  }) => number;
  getPremiumRate: (
    valueKey: string,
    tokenType: string,
    inputTokenCount?: number | null,
  ) => number | null;
  getCacheMultiplier: ({
    valueKey,
    cacheType,
    model,
    endpoint,
    endpointTokenConfig,
    inputTokenCount,
    at,
  }: {
    valueKey?: string;
    cacheType?: 'write' | 'read';
    model?: string;
    endpoint?: string;
    endpointTokenConfig?: Record<string, Record<string, number>>;
    inputTokenCount?: number | null;
    /** As in getMultiplier. */
    at?: number;
  }) => number | null;
  defaultRate: number;
  cacheTokenValues: Record<
    string,
    {
      write: number;
      read: number;
    }
  >;
} {
  const { matchModelName, findMatchingPattern } = txDeps;
  const now = txDeps.now ?? Date.now;
  const parsedFrom = new Map<string, number>();

  /**
   * The dated step of `valueKey` in force at `at`, if any: the latest one whose
   * `from` has passed. Read from the export on every call, so the table a spec
   * pins and the one billing reads cannot drift apart; only the parse is cached.
   *
   * A non-finite `at` throws: every comparison against NaN is false, so it would
   * bill the pre-step rate in silence — a repricing script fed a transaction
   * without `createdAt`, refunding at the wrong side of the step.
   */
  function getDatedRate(valueKey: string, atArg?: number): DatedTokenValue | undefined {
    const steps = datedTokenValues[valueKey];
    if (!steps) {
      return undefined;
    }
    // The clock is read only here, for the few keys that carry a step.
    const at = atArg ?? now();
    if (!Number.isFinite(at)) {
      throw new TypeError(`pricing instant for ${valueKey} is not a finite epoch: ${at}`);
    }
    let current: DatedTokenValue | undefined;
    let currentFrom = -Infinity;
    for (const step of steps) {
      let from = parsedFrom.get(step.from);
      if (from === undefined) {
        from = Date.parse(step.from);
        parsedFrom.set(step.from, from);
      }
      if (from <= at && from > currentFrom) {
        current = step;
        currentFrom = from;
      }
    }
    return current;
  }

  function getBaseRate(valueKey: string, tokenType: 'prompt' | 'completion', at?: number): number {
    return (
      getDatedRate(valueKey, at)?.[tokenType] ?? tokenValues[valueKey]?.[tokenType] ?? defaultRate
    );
  }

  /**
   * Retrieves the key associated with a given model name.
   */
  function getValueKey(model: string, endpoint?: string): string | undefined {
    if (!model || typeof model !== 'string') {
      return undefined;
    }

    if (!endpoint || (typeof endpoint === 'string' && !tokenValues[endpoint])) {
      const matchedKey = findMatchingPattern(model, tokenValues);
      if (matchedKey) {
        return matchedKey;
      }
    }

    const modelName = matchModelName(model, endpoint);
    if (!modelName) {
      return undefined;
    }

    if (modelName.includes('gpt-3.5-turbo-16k')) {
      return '16k';
    } else if (modelName.includes('gpt-3.5')) {
      return '4k';
    } else if (modelName.includes('gpt-4-vision')) {
      return 'gpt-4-1106';
    } else if (modelName.includes('gpt-4-0125')) {
      return 'gpt-4-1106';
    } else if (modelName.includes('gpt-4-turbo')) {
      return 'gpt-4-1106';
    } else if (modelName.includes('gpt-4-32k')) {
      return '32k';
    } else if (modelName.includes('gpt-4')) {
      return '8k';
    }

    return undefined;
  }

  /**
   * Checks if premium (tiered) pricing applies and returns the premium rate.
   */
  function getPremiumRate(
    valueKey: string,
    tokenType: string,
    inputTokenCount?: number | null,
  ): number | null {
    if (inputTokenCount == null) {
      return null;
    }
    const premiumEntry = premiumTokenValues[valueKey];
    if (!premiumEntry || inputTokenCount <= premiumEntry.threshold) {
      return null;
    }
    return premiumEntry[tokenType as 'prompt' | 'completion'] ?? null;
  }

  /**
   * Retrieves the multiplier for a given value key and token type.
   */
  function getMultiplier({
    model,
    valueKey,
    endpoint,
    tokenType,
    inputTokenCount,
    endpointTokenConfig,
    at,
  }: {
    model?: string;
    valueKey?: string;
    endpoint?: string;
    tokenType?: 'prompt' | 'completion';
    inputTokenCount?: number;
    endpointTokenConfig?: Record<string, Record<string, number>>;
    at?: number;
  }): number {
    if (endpointTokenConfig && model) {
      // 0.8.7: override PARCIAL só precifica o que lista; o resto cai nas
      // tabelas padrão (cobrança casa com o tokenConfig anunciado) em vez
      // de cobrar defaultRate.
      const modelConfig = endpointTokenConfig[model];
      if (modelConfig) {
        return modelConfig[tokenType as string] ?? defaultRate;
      }
    }

    if (valueKey && tokenType) {
      const premiumRate = getPremiumRate(valueKey, tokenType, inputTokenCount);
      if (premiumRate != null) {
        return premiumRate;
      }
      return getBaseRate(valueKey, tokenType, at);
    }

    if (!tokenType || !model) {
      return 1;
    }

    valueKey = getValueKey(model, endpoint);
    if (!valueKey) {
      return defaultRate;
    }

    const premiumRate = getPremiumRate(valueKey, tokenType, inputTokenCount);
    if (premiumRate != null) {
      return premiumRate;
    }

    return getBaseRate(valueKey, tokenType, at);
  }

  /**
   * Retrieves the cache multiplier for a given value key and token type.
   */
  /**
   * Checks if premium (tiered) cache pricing applies and returns the premium rate.
   */
  function getPremiumCacheRate(
    valueKey: string,
    cacheType: 'write' | 'read',
    inputTokenCount?: number | null,
  ): number | null {
    if (inputTokenCount == null) {
      return null;
    }
    const premiumEntry = premiumCacheTokenValues[valueKey];
    if (!premiumEntry || inputTokenCount <= premiumEntry.threshold) {
      return null;
    }
    return premiumEntry[cacheType] ?? null;
  }

  function getCacheMultiplier({
    valueKey,
    cacheType,
    model,
    endpoint,
    endpointTokenConfig,
    inputTokenCount,
    at,
  }: {
    valueKey?: string;
    cacheType?: 'write' | 'read';
    model?: string;
    endpoint?: string;
    endpointTokenConfig?: Record<string, Record<string, number>>;
    inputTokenCount?: number | null;
    at?: number;
  }): number | null {
    if (endpointTokenConfig && model) {
      const modelConfig = endpointTokenConfig[model];
      if (modelConfig) {
        return modelConfig[cacheType as string] ?? null;
      }
    }

    if (valueKey && cacheType) {
      return (
        getPremiumCacheRate(valueKey, cacheType, inputTokenCount) ??
        getDatedRate(valueKey, at)?.[cacheType] ??
        cacheTokenValues[valueKey]?.[cacheType] ??
        null
      );
    }

    if (!cacheType || !model) {
      return null;
    }

    valueKey = getValueKey(model, endpoint);
    if (!valueKey) {
      return null;
    }

    return (
      getPremiumCacheRate(valueKey, cacheType, inputTokenCount) ??
      getDatedRate(valueKey, at)?.[cacheType] ??
      cacheTokenValues[valueKey]?.[cacheType] ??
      null
    );
  }

  return {
    tokenValues,
    premiumTokenValues,
    getValueKey,
    getMultiplier,
    getPremiumRate,
    getCacheMultiplier,
    defaultRate,
    cacheTokenValues,
  };
}

export type TxMethods = ReturnType<typeof createTxMethods>;
