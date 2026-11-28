/**
 * Ported from api/models/fleetPricing.fixture.js at v0.2.10 (commit c200487b8)
 * during the 0.8.5 merge. The price table moved into this package on 0.8.5, and
 * the fork's fleet-coverage suite came in dead — `require('./tx')` on a path
 * that no longer exists — so it lives here now, beside the table it guards.
 *
 * The lists are the fork's, transcribed by hand from model_catalog.yml in the
 * labschat-ansible repository, and can fall behind it: nothing here reads the
 * inventory. This is a guard against deletion and inheritance, not omission.
 */
export type FleetModel = {
  model: string;
  endpoint: string;
  prompt: number;
  completion: number;
  cache?: { write?: number; read: number };
};
export type PricingGap = {
  model: string;
  endpoint: string;
  inherits: string | null;
  billed: { prompt: number; completion: number };
  cost: { prompt: number; completion: number } | null;
  note: string;
};
export type PremiumTier = {
  model: string;
  endpoint: string;
  threshold: number;
  prompt: number;
  completion: number;
  cacheDoesNotTier?: {
    read: number;
    providerChargesAbove: number;
    write?: number;
    providerChargesWriteAbove?: number;
  };
  cacheFallsBackOnPurpose?: { write: { below: number; above: number } };
};
export type DatedRate = {
  model: string;
  changesOn: string;
  then: { prompt: number; completion: number };
  alsoCache: { write: number; read: number };
  /**
   * The first release whose tree carries the step (the root package.json
   * version). From FLEET_LEAD_DAYS before `changesOn` the spec is red on a tree
   * older than this, and the release's own version bump is what turns it green.
   */
  shipsIn: string;
};

/**
 * How early the release alarm fires: tag, soak and promote all fit in it. The
 * alarm reads only the tree, never the fleet: the release gate needs this suite
 * green on the release commit, so a condition only the promotion could satisfy
 * would block the very release it waits for. Whether every tenant runs the step
 * is `dated_step.fleet_since` in provider-costs.yaml, nagged by the daily
 * scripts/pricing-watch.cjs, which gates nothing.
 */
export const FLEET_LEAD_DAYS = 30;
export type NoCacheRate = { model: string; why: string };

/**
 * The models the fleet actually serves, and what each one must cost.
 *
 * This file exists OUTSIDE tx.js on purpose. A price key and the assertion that
 * protects it must not live in the same file: PR #26 renamed `api/models/tx.js`
 * to `packages/data-schemas/src/methods/tx.ts` and dropped nine keys — including
 * every Sabiá and three Gemini — and CI stayed green, because `tx.spec.js` was
 * replaced by `tx.spec.ts` and the assertions went out with the data they
 * guarded. A fixture the rename cannot carry away is the guard that survives.
 *
 * Source of the tenant column: the fleet inventory
 * (labschat-ansible, group_vars/labschat_hosts/model_catalog.yml ∩ each
 * host_vars/<slug>/vars.yml `labschat_models.enabled`), cross-checked against
 * the client contract spreadsheet on 2026-09-03.
 */

/**
 * Models with their OWN entry in tokenValues. `prompt`/`completion` are what the
 * fleet bills, in US dollars per 1M tokens.
 *
 * A model here must resolve to a key equal to its own name. Anything else means
 * `findMatchingPattern` fell through to a neighbour — see PRICING_GAPS.
 */
export const FLEET_MODELS: FleetModel[] = [
  // --- OpenAI ---------------------------------------------------------------
  { model: 'gpt-5.4-mini', endpoint: 'openAI', prompt: 0.75, completion: 4.5 },
  { model: 'gpt-5.4-nano', endpoint: 'openAI', prompt: 0.2, completion: 1.25 },
  { model: 'gpt-5.4', endpoint: 'openAI', prompt: 2.5, completion: 15 },
  // smoke-prod, 2026-11-20: labschat-mcp#13; cache and premium stay unchanged.
  {
    model: 'gpt-5.6-luna',
    endpoint: 'openAI',
    prompt: 0.5,
    completion: 1.2,
    cache: { write: 0.25, read: 0.02 },
  },
  // Fleet default since 2026-11-27 (labschat-ansible#587). Read the same day on
  // developers.openai.com/api/docs/pricing, standard tier; long context in
  // PREMIUM_TIERS.
  {
    model: 'gpt-6-luna',
    endpoint: 'openAI',
    prompt: 0.1,
    completion: 0.5,
    cache: { write: 0.125, read: 0.01 },
  },
  { model: 'gpt-5-mini', endpoint: 'openAI', prompt: 0.25, completion: 2 },
  { model: 'gpt-5', endpoint: 'openAI', prompt: 1.25, completion: 10 },

  // Requesty EU: measured token rates (labschat-mcp#13, 2026-11-20), cache
  // from Gestao/2026-11-10-auditoria-precos.md. Argon writes retain full input
  // billing; the audit measured only its cache read, not a separate write rate.
  {
    model: 'vertex/gemini-4-argon@eu',
    endpoint: 'LabsChat.Ai',
    prompt: 2.31,
    completion: 11.55,
    cache: { read: 0.1155 },
  },
  {
    model: 'tensorx/qwen3.8',
    endpoint: 'LabsChat.Ai',
    prompt: 2.625,
    completion: 6.3,
    cache: { write: 2.625, read: 0.6615 },
  },

  // --- Google ---------------------------------------------------------------
  {
    model: 'gemini-3.7-flash',
    endpoint: 'google',
    prompt: 0.75,
    completion: 3.75,
    cache: { write: 0.75, read: 0.075 },
  },
  // 3.8 Flash: promo até 31/12/2026, o dobro entra em 01/01/2027 — o degrau
  // vive em DATED_RATES, como o da 3.6 e da 3.7. O cache é o de
  // cacheTokenValues (write na tarifa de input), exigido pelo DATED_RATES.
  {
    model: 'gemini-3.8-flash',
    endpoint: 'google',
    prompt: 0.75,
    completion: 3.75,
    cache: { write: 0.75, read: 0.075 },
  },
  {
    model: 'gemini-3.6-flash',
    endpoint: 'google',
    prompt: 0.75,
    completion: 3.75,
    cache: { write: 0.75, read: 0.075 },
  },
  // Gemini 4 on the direct `google` endpoint (labschat-ansible#549, canary).
  // ai.google.dev/gemini-api/docs/pricing, read 2026-11-23: implicit caching
  // only, so `read` is the published context-caching price and `write` keeps
  // the 3.x convention of the input rate.
  {
    model: 'gemini-4-carbon',
    endpoint: 'google',
    prompt: 2,
    completion: 10,
    cache: { write: 2, read: 0.1 },
  },
  {
    model: 'gemini-4-hydrogen',
    endpoint: 'google',
    prompt: 1.5,
    completion: 7.5,
    cache: { write: 1.5, read: 0.075 },
  },
  {
    model: 'gemini-4-neon',
    endpoint: 'google',
    prompt: 3,
    completion: 15,
    cache: { write: 3, read: 0.15 },
  },
  { model: 'gemini-3.5-flash-lite', endpoint: 'google', prompt: 0.3, completion: 2.5 },
  {
    model: 'gemini-3-flash-preview',
    endpoint: 'google',
    prompt: 0.5,
    completion: 3,
    cache: { write: 0.5, read: 0.05 },
  },
  { model: 'gemini-3.1-flash-lite', endpoint: 'google', prompt: 0.25, completion: 1.5 },
  {
    model: 'gemini-2.5-flash',
    endpoint: 'google',
    prompt: 0.3,
    completion: 2.5,
    cache: { write: 0.3, read: 0.03 },
  },
  // Base tier. Above 200k input tokens this model bills 2.5/15 from
  // premiumTokenValues — a THIRD pricing layer, asserted separately below.
  //
  // No `cache.write`: leaving it out of cacheTokenValues is what keeps the
  // tier-aware fallback, which on that side is Google's own rate at both tiers.
  // See cacheFallsBackOnPurpose in PREMIUM_TIERS.
  {
    model: 'gemini-2.5-pro',
    endpoint: 'google',
    prompt: 1.25,
    completion: 10,
    cache: { read: 0.125 },
  },

  // --- Anthropic ------------------------------------------------------------
  { model: 'claude-haiku-4-5', endpoint: 'anthropic', prompt: 1, completion: 5 },

  // --- DeepSeek, the vendor's own API (NOT the OpenRouter route) -------------
  // Same model, different seller, different price. The OpenRouter entries below
  // must never be copied from this one — that is exactly the mistake the
  // LabsChat.Ai tokenConfig made.
  // DeepSeek publishes a peak and an off-peak rate, off-peak being half, with
  // peak at 01:00-04:00 and 06:00-10:00 UTC on weekdays — the small hours in
  // BRT. A table holds one number, so these are the traffic-weighted average:
  // 93.3% of the fleet's 20.14M DeepSeek tokens over 60 days fall outside the
  // peak window, measured on the production ledger 2026-09-09. Off-peak alone
  // would under-bill by ~6.7%, always in the same direction.
  {
    model: 'deepseek-v4-flash',
    endpoint: 'Deepseek',
    prompt: 0.16005,
    completion: 0.6402,
    cache: { write: 0.16005, read: 0.003201 },
  },
  // The provider's canonical name for the same model and price. The menu spec
  // asks for it; the legacy id above stays served for restored conversations.
  {
    model: 'deepseek-flash',
    endpoint: 'Deepseek',
    prompt: 0.16005,
    completion: 0.6402,
    cache: { write: 0.16005, read: 0.003201 },
  },
  // Back on the menu 2026-11-27: the provider kept V4 Pro (DeepSeek-V4-Pro-0813)
  // instead of routing it to Flash. Same weighting as Flash above.
  {
    model: 'deepseek-v4-pro',
    endpoint: 'Deepseek',
    prompt: 0.70422,
    completion: 2.11266,
    cache: { write: 0.70422, read: 0.023474 },
  },

  // --- xAI ------------------------------------------------------------------
  // `write` sai do gêmeo em 2026-09-10, junto com o degrau: declarado, ele
  // achatava a criação de cache em 1.25 através do limite de 200k, e um pedido
  // de 250k pagava metade. Ausente, cai no multiplicador de entrada, que é o
  // único ciente do degrau. Pinado em PREMIUM_TIERS.cacheFallsBackOnPurpose.
  {
    model: 'grok-4.3',
    endpoint: 'Grok',
    prompt: 1.25,
    completion: 2.5,
    cache: { read: 0.2 },
  },
  {
    model: 'grok-4.20',
    endpoint: 'Grok',
    prompt: 1.25,
    completion: 2.5,
    cache: { read: 0.2 },
  },

  // --- Maritaca -------------------------------------------------------------
  // The nine keys PR #26 deletes start here: every assertion below is one the
  // branch drops along with the data.
  { model: 'sabiazinho-4', endpoint: 'Maritaca', prompt: 1 / 5.5, completion: 4 / 5.5 },
  { model: 'sabia-4', endpoint: 'Maritaca', prompt: 5 / 5.5, completion: 20 / 5.5 },
  { model: 'sabia-4-thinking', endpoint: 'Maritaca', prompt: 5 / 5.5, completion: 40 / 5.5 },

  // --- Served through OpenRouter -------------------------------------------
  // A different seller of the same model, at a different price. Never copy a
  // direct-API figure into one of these — that is the mistake that overcharged
  // LabsChat.Ai by 67% for months. The origin provider's OpenRouter price is
  // the rule since 2026-10-20 (tx.ts explains the difference).
  //
  // `cache.read` is the origin provider's cached-input price where one exists
  // (Z.AI for glm, Moonshot for kimi, owner's decision of 2026-10-20), and the
  // catalog's input_cache_read for the rest. Re-reading glm-5.2 off the
  // catalog gives 0.14, a reseller's figure, not a correction.
  //
  // This paragraph used to warn that the direct DeepSeek figures had no source
  // and should be treated as unverified — a tenfold gap against the aggregator
  // that nobody could explain. That was true and it was closed on 2026-09-09:
  // the direct figures now come from DeepSeek's own published table, weighted
  // across its peak window, and the gap is what a published table says it is:
  // OpenRouter's cached read on flash is ~26% of input, the direct endpoint's
  // 2.00%. Both sides are sourced now, and neither is the baseline for the
  // other — they are two sellers with two price lists.
  // The served id is the `~…-latest` alias. tx.ts still carries
  // `deepseek/deepseek-v4-flash` at 0.091/0.182 (`served: false` in
  // provider-costs.yaml): drop the `~`, or pin without `-latest`, and
  // findMatchingPattern lands there — a different price, not a rounding. What
  // closes it is CI reading the inventory.
  {
    model: '~deepseek/deepseek-v4-flash-latest',
    endpoint: 'OpenRouter',
    // Source and history in pricing/provider-costs.yaml.
    prompt: 0.0434,
    completion: 0.3,
    cache: { write: 0.0434, read: 0.035 },
  },
  // Z.AI's price, the origin provider. The 0.966/3.036 this entry carried
  // until 2026-09-10 was glm-5.1's; the 0.28/0.88 after it was a catalogue
  // read no endpoint lists any more.
  {
    model: 'z-ai/glm-5.2',
    endpoint: 'OpenRouter',
    prompt: 1.4,
    completion: 4.4,
    cache: { write: 1.4, read: 0.26 },
  },
  {
    model: 'z-ai/glm-5.3',
    endpoint: 'OpenRouter',
    prompt: 1.4,
    completion: 4.4,
    cache: { write: 1.4, read: 0.26 },
  },
  {
    model: 'z-ai/glm-5.3-flash',
    endpoint: 'OpenRouter',
    prompt: 0.15,
    completion: 0.5,
    cache: { write: 0.15, read: 0.03 },
  },
  {
    model: 'moonshotai/kimi-k2.6',
    endpoint: 'OpenRouter',
    prompt: 0.95,
    completion: 4,
    cache: { write: 0.95, read: 0.16 },
  },
  {
    model: 'moonshotai/kimi-k2.7-code',
    endpoint: 'OpenRouter',
    prompt: 0.95,
    completion: 4,
    cache: { write: 0.95, read: 0.19 },
  },
  // Replaces the K2 pair in the menu; Moonshot retires K2 by the end of 2026.
  {
    model: 'moonshotai/kimi-k3.1-pro',
    endpoint: 'OpenRouter',
    prompt: 2,
    completion: 10,
    cache: { write: 2, read: 0.2 },
  },
  {
    model: 'minimax/minimax-m3',
    endpoint: 'OpenRouter',
    prompt: 0.3,
    completion: 1.2,
    cache: { write: 0.3, read: 0.06 },
  },
  // An ESTIMATE, not a tariff, and the only entry here that is. The catalog
  // returns -1 for the router: it picks a model per request. The number is the
  // price of `deepseek/deepseek-v4-pro`, the model the previous hand-written
  // tokenConfig used as its proxy, refreshed to what that proxy costs today.
  // Moved up from PRICING_GAPS, which is what that list is a ratchet for.
  //
  // The cache twin follows the SAME proxy, and review is why: accepting the
  // proxy for prompt and completion and refusing it for the cache read would
  // have billed cached tokens at the full input rate through the fallback — 12x —
  // while the commit that introduced it argues that overcharging earns nothing.
  // Served again 2026-11-27. Prompt and completion sit above today's cost; the
  // cache read did not — Relace, the account's ZDR route, charges 0.20 for it
  // and the pin billed 0.079605. Raised to 0.20 by the owner (D5, 2026-11-27).
  {
    model: 'deepseek/deepseek-v4-pro',
    endpoint: 'OpenRouter',
    prompt: 0.95526,
    completion: 1.91052,
    cache: { write: 0.95526, read: 0.2 },
  },
  {
    model: 'openrouter/auto',
    endpoint: 'OpenRouter',
    prompt: 0.95526,
    completion: 1.91052,
    cache: { write: 0.95526, read: 0.2 },
  },

  // Served by the LabsChat.Ai endpoint and absent from its menu, so a restored
  // conversation or an API call still reaches them. Found by diffing the live
  // models.default against the render — the only models in the fleet billing
  // BELOW cost: both resolved to `qwen3` at 0.035/0.138 while qwen3.7-max
  // really costs 1.475/4.425. A 97% undercharge, 42x on the input side.
  {
    model: 'qwen/qwen3.7-plus',
    endpoint: 'OpenRouter',
    prompt: 0.32,
    completion: 1.28,
    cache: { write: 0.4, read: 0.064 },
  },
  {
    model: 'qwen/qwen3.7-max',
    endpoint: 'OpenRouter',
    prompt: 1.475,
    completion: 4.425,
    cache: { write: 1.84375, read: 0.295 },
  },
  // labschat-ansible#549 (canary). OpenRouter list price, read 2026-11-23,
  // with no margin, like qwen3.7-max. Without its own key the id falls back
  // to the bare `qwen` rate, 0.08/0.33.
  {
    model: 'qwen/qwen4-max',
    endpoint: 'OpenRouter',
    prompt: 1.425,
    completion: 4.275,
    cache: { write: 1.78125, read: 0.07125 },
  },
];

/**
 * Models the fleet serves that have NO entry of their own, and the neighbour
 * whose tariff they inherit instead.
 *
 * This list is a ratchet, not a permission. It documents the exact state
 * measured on 2026-09-03, so pricing one of these correctly FAILS this file and
 * forces the entry up into FLEET_MODELS with a real number.
 *
 * What it does NOT do is catch a model added to the fleet inventory and priced
 * nowhere: nothing here reads model_catalog.yml, which lives in another
 * repository. FLEET_MODELS is transcribed from it by hand and can fall behind.
 * Closing that gap means teaching CI to read the inventory; until then this is
 * a guard against deletion and inheritance, not against omission.
 *
 * `billed` is what the fleet charges today. `cost` is what the provider charges,
 * read from https://openrouter.ai/api/v1/models on 2026-09-03. The gap between
 * them comes straight out of the user's credit balance: 1,000,000 credits is
 * US$ 1.00 of provider spend.
 */
export const PRICING_GAPS: PricingGap[] = [
  // Empty, and that is the point of the ratchet: `openrouter/auto` was the one
  // entry here and it moved into FLEET_MODELS on 2026-09-09 with a number. The
  // list stays so the next inheritance gap has a documented home.
];

/**
 * Tiered pricing: models that bill a higher rate above an input-token
 * threshold, from `premiumTokenValues`. This is a third layer on top of
 * tokenConfig and tokenValues, and it is easy to miss — reading the base rate
 * alone under-reports what a long-context request actually costs.
 */
export const PREMIUM_TIERS: PremiumTier[] = [
  {
    // travessia 0.8.8 (10/10): long-context tier da OpenAI — 2x input, 1.5x
    // output acima de 272k. Entrou com o stable e foi ancorado no
    // pricing/provider-costs.yaml no mesmo dia (premium_tier nas linhas).
    model: 'gpt-5.4',
    endpoint: 'openAI',
    threshold: 272000,
    prompt: 5,
    completion: 22.5,
  },
  {
    model: 'gpt-5.6-luna',
    endpoint: 'openAI',
    threshold: 272000,
    prompt: 0.4,
    completion: 1.8,
  },
  {
    model: 'gpt-6-luna',
    endpoint: 'openAI',
    threshold: 272000,
    prompt: 0.2,
    completion: 0.75,
  },
  {
    model: 'gemini-2.5-pro',
    endpoint: 'google',
    threshold: 200000,
    prompt: 2.5,
    completion: 15,
    // getCacheMultiplier is never given inputTokenCount, so anything written
    // into cacheTokenValues is flat across this step. The two sides therefore
    // need opposite treatment, and both are pinned below.
    //
    // The two sides are not the same trade. On `read`, the base 0.125 replaces
    // a fallback that billed the full tier-aware input rate — 2.5 — so it is a
    // large overcharge swapped for a small undercharge. On `write` the fallback
    // was ALSO 2.5 and that was the right number, so pinning 1.25 introduces a
    // 2x undercharge on cache creation above 200k that did not exist before.
    // Accepted to keep the read fix, declared so it is not silent, and pinned
    // so undoing it has to be deliberate.
    // `read` is pinned flat and undercharges above the step — the price of
    // fixing a 10-20x overcharge below it.
    cacheDoesNotTier: { read: 0.125, providerChargesAbove: 0.25 },
    // `write` is deliberately absent from cacheTokenValues, so it keeps falling
    // back to the tier-aware input rate, which is Google's own figure on both
    // sides of the step. Pinned so nobody "completes" the entry and flattens it.
    cacheFallsBackOnPurpose: { write: { below: 1.25, above: 2.5 } },
  },
  // Entraram em 2026-09-10 com o degrau que faltava. A xAI cobra em duas faixas
  // a partir de 200k tokens de prompt, e `premiumTokenValues` não tinha entrada
  // nenhuma para grok: acima do limite a frota cobrava 1.25/2.5 achatado contra
  // 2.50/5.00 do provedor — metade. Três revisões independentes apontaram que a
  // correção tinha ido para tx.js sem asserção que a segurasse.
  {
    model: 'grok-4.3',
    endpoint: 'Grok',
    threshold: 200000,
    prompt: 2.5,
    completion: 5,
    // Mesma assimetria do gemini acima, e pelo mesmo motivo: getCacheMultiplier
    // não recebe inputTokenCount, então o cache é achatado através do degrau. A
    // xAI cobra 0.20 abaixo e 0.40 acima; a imagem cobra 0.20 nos dois lados.
    // Subcobra 2x em leitura de cache acima de 200k — declarado para não ser
    // silencioso, e pinado para desfazer ter de ser deliberado.
    cacheDoesNotTier: { read: 0.2, providerChargesAbove: 0.4 },
    // `write` fora de cacheTokenValues de propósito, como no gemini acima: com
    // ele declarado a escrita ficava achatada em 1.25 através do degrau, e a
    // criação de cache de um pedido de 250k custava metade. Ausente, cai no
    // multiplicador de entrada, que é ciente do degrau — 1.25 abaixo, 2.5 acima.
    cacheFallsBackOnPurpose: { write: { below: 1.25, above: 2.5 } },
  },
  {
    model: 'grok-4.20',
    endpoint: 'Grok',
    threshold: 200000,
    prompt: 2.5,
    completion: 5,
    cacheDoesNotTier: { read: 0.2, providerChargesAbove: 0.4 },
    cacheFallsBackOnPurpose: { write: { below: 1.25, above: 2.5 } },
  },
  // Encontrado na revisão independente da PR #54: o catalogo publica um
  // override em degrau para esta rota (min_prompt_tokens 256000), e nenhuma
  // assercao o alcançava — a checagem reversa do spec so enxerga degrau que
  // exista na propria imagem, e o espelho era o que faltava. threshold 255999,
  // um abaixo da borda do provedor, porque getPremiumRate degrau em
  // inputTokenCount > threshold e o provedor em >= 256000.
  // Diferente dos tres acima: aqui o provedor PUBLICA os precos de cache acima
  // do degrau, e ambos ficam achatados na tabela — read 0.064 contra 0.192,
  // write 0.4 contra 1.2, subcobranca de 3x dos dois lados acima de 256k.
  // Declarado e pinado para nao ser silencio, como nos outros.
  {
    model: 'qwen/qwen3.7-plus',
    endpoint: 'OpenRouter',
    threshold: 255999,
    prompt: 0.96,
    completion: 3.84,
    cacheDoesNotTier: {
      read: 0.064,
      providerChargesAbove: 0.192,
      write: 0.4,
      providerChargesWriteAbove: 1.2,
    },
  },
];

/**
 * Rates a provider publishes with a dated step, and the step itself. FLEET_MODELS
 * holds the figure before `changesOn`; this holds the one after. The image bills
 * both from `datedTokenValues` in tx.ts, so the spec checks that table carries
 * this exact step and that getMultiplier answers each side of it.
 *
 * This list used to be an alarm, red thirty days before the date, because
 * the new figure could only be shipped and converged, never scheduled. A step
 * in the image needs no lead time of its own; the fleet still has to run an
 * image that carries it before `changesOn`, which no test here can see. So the
 * alarm stays in two halves: this suite is red from FLEET_LEAD_DAYS before the
 * date while the tree is older than `shipsIn` (cut the release), and the daily
 * pricing-watch is red until `dated_step.fleet_since` records the promotion.
 *
 * `alsoCache` is not decoration. The step moves the cache rates too, and a step
 * that moved tokenValues alone would leave cached reads undercharging for good.
 */
export const DATED_RATES: DatedRate[] = [
  {
    model: 'gemini-3.7-flash',
    // Google's boundary, not ours: the rate steps on Pacific time, which is
    // 05:00 on New Year's Day in BRT.
    changesOn: '2027-01-01T00:00:00-08:00',
    then: { prompt: 1.5, completion: 7.5 },
    alsoCache: { write: 1.5, read: 0.15 },
    shipsIn: '0.7.18',
  },
  {
    model: 'gemini-3.6-flash',
    changesOn: '2027-01-01T00:00:00-08:00',
    then: { prompt: 1.5, completion: 7.5 },
    alsoCache: { write: 1.5, read: 0.15 },
    shipsIn: '0.7.18',
  },
  {
    model: 'gemini-3.8-flash',
    changesOn: '2027-01-01T00:00:00-08:00',
    then: { prompt: 1.5, completion: 7.5 },
    alsoCache: { write: 1.5, read: 0.15 },
    shipsIn: '0.7.18',
  },
  {
    model: 'gemini-4-carbon',
    // ai.google.dev/gemini-api/docs/pricing, read 2026-11-23: 2/10 and cache
    // 0.10 "through November 30, 2026", 4/20 and 0.20 "starting December 1".
    // Pacific time, Google's billing clock, like the Flash step above.
    changesOn: '2026-12-01T00:00:00-08:00',
    then: { prompt: 4, completion: 20 },
    alsoCache: { write: 4, read: 0.2 },
    shipsIn: '0.7.23',
  },
];

/**
 * `m` as the fleet bills it at `at`: its FLEET_MODELS figure, or the DATED_RATES
 * step in force. The coverage specs compare against this, so the boundary does
 * not turn them red on the day the image starts billing the new rate.
 */
export function fleetRateAt(m: FleetModel, at: number): FleetModel {
  const step = DATED_RATES.filter((d) => d.model === m.model && Date.parse(d.changesOn) <= at).sort(
    (a, b) => Date.parse(b.changesOn) - Date.parse(a.changesOn),
  )[0];
  return step ? { ...m, ...step.then, cache: step.alsoCache } : m;
}

/**
 * Models with no cache twin in cacheTokenValues, and why that is acceptable.
 *
 * A missing twin is not free: getCacheMultiplier returns null on a miss and
 * Transaction.js bills the full input rate. It only costs money when the
 * provider actually reports cached tokens — so the exception has to name the
 * provider, not just the model.
 */
export const NO_CACHE_RATE: NoCacheRate[] = [
  {
    model: 'sabiazinho-4',
    why: 'Maritaca publishes no prompt-caching product and reports no cached tokens.',
  },
  { model: 'sabia-4', why: 'Same — Maritaca.' },
  { model: 'sabia-4-thinking', why: 'Same — Maritaca.' },
];

/** No measured write tariff: keep Transaction's full-input fallback. */
export const FULL_INPUT_CACHE_WRITE: NoCacheRate[] = [
  {
    model: 'vertex/gemini-4-argon@eu',
    why: 'The 2026-11-10 audit measured cache read only; writes fall back to prompt billing.',
  },
];
