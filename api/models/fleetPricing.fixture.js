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
const FLEET_MODELS = [
  // --- OpenAI ---------------------------------------------------------------
  { model: 'gpt-5.4-mini', endpoint: 'openAI', prompt: 0.75, completion: 4.5 },
  { model: 'gpt-5.4-nano', endpoint: 'openAI', prompt: 0.2, completion: 1.25 },
  { model: 'gpt-5.4', endpoint: 'openAI', prompt: 2.5, completion: 15 },
  { model: 'gpt-5.6-luna', endpoint: 'openAI', prompt: 0.2, completion: 1.2 },
  { model: 'gpt-5-mini', endpoint: 'openAI', prompt: 0.25, completion: 2 },
  { model: 'gpt-5', endpoint: 'openAI', prompt: 1.25, completion: 10 },

  // --- Google ---------------------------------------------------------------
  { model: 'gemini-3.7-flash', endpoint: 'google', prompt: 1.5, completion: 7.5 },
  { model: 'gemini-3.6-flash', endpoint: 'google', prompt: 1.5, completion: 7.5 },
  { model: 'gemini-3.5-flash-lite', endpoint: 'google', prompt: 0.3, completion: 2.5 },
  { model: 'gemini-3.1-flash-lite', endpoint: 'google', prompt: 0.25, completion: 1.5 },
  { model: 'gemini-2.5-flash', endpoint: 'google', prompt: 0.3, completion: 2.5 },
  { model: 'gemini-2.5-flash-lite', endpoint: 'google', prompt: 0.1, completion: 0.4 },
  // Base tier. Above 200k input tokens this model bills 2.5/15 from
  // premiumTokenValues — a THIRD pricing layer, asserted separately below.
  { model: 'gemini-2.5-pro', endpoint: 'google', prompt: 1.25, completion: 10 },

  // --- Anthropic ------------------------------------------------------------
  { model: 'claude-haiku-4-5', endpoint: 'anthropic', prompt: 1, completion: 5 },

  // --- DeepSeek, the vendor's own API (NOT the OpenRouter route) -------------
  // Same model, different seller, different price. The OpenRouter entries below
  // must never be copied from these two — that is exactly the mistake the
  // LabsChat.Ai tokenConfig made.
  { model: 'deepseek-v4-flash', endpoint: 'Deepseek', prompt: 0.14, completion: 0.28 },
  { model: 'deepseek-v4-pro', endpoint: 'Deepseek', prompt: 1.74, completion: 3.48 },

  // --- xAI ------------------------------------------------------------------
  { model: 'grok-4.3', endpoint: 'Grok', prompt: 1.25, completion: 2.5 },
  { model: 'grok-4.20', endpoint: 'Grok', prompt: 1.25, completion: 2.5 },

  // --- Maritaca -------------------------------------------------------------
  // The nine keys PR #26 deletes start here: every assertion below is one the
  // branch drops along with the data.
  { model: 'sabiazinho-4', endpoint: 'Maritaca', prompt: 0.2, completion: 0.8 },
  { model: 'sabia-4', endpoint: 'Maritaca', prompt: 1, completion: 4 },
  { model: 'sabia-4-thinking', endpoint: 'Maritaca', prompt: 1, completion: 8 },
];

/**
 * Models the fleet serves that have NO entry of their own, and the neighbour
 * whose tariff they inherit instead.
 *
 * This list is a ratchet, not a permission. It documents the exact state
 * measured on 2026-09-03 so that:
 *
 *   - pricing one of these correctly FAILS this file, forcing the entry to move
 *     up into FLEET_MODELS with a real number;
 *   - adding a new fleet model without pricing it fails too, because it appears
 *     in neither list.
 *
 * `billed` is what the fleet charges today. `cost` is what the provider charges,
 * read from https://openrouter.ai/api/v1/models on 2026-09-03. The gap between
 * them comes straight out of the user's credit balance: 1,000,000 credits is
 * US$ 1.00 of provider spend.
 */
const PRICING_GAPS = [
  {
    model: 'openrouter/auto',
    endpoint: 'OpenRouter',
    inherits: null, // matches nothing at all — falls through to defaultRate
    billed: { prompt: 6, completion: 6 },
    cost: null, // routed per request; the API returns -1, so there is no tariff
    note: 'No key matches, so this bills the 6.00 defaultRate. The LabsChat.Ai tokenConfig hides it at 1.74/3.48; every tenant without that block pays 6.00.',
  },
  {
    model: '~deepseek/deepseek-v4-flash-latest',
    endpoint: 'OpenRouter',
    inherits: 'deepseek-v4-flash',
    billed: { prompt: 0.14, completion: 0.28 },
    cost: { prompt: 0.05, completion: 0.16 },
    note: 'Served to J.A., which has credits enabled. Inherits the vendor-API tariff and bills +180%/+75%.',
  },
  {
    model: 'deepseek/deepseek-v4-flash',
    endpoint: 'OpenRouter',
    inherits: 'deepseek-v4-flash',
    billed: { prompt: 0.14, completion: 0.28 },
    cost: { prompt: 0.0809, completion: 0.1618 },
  },
  {
    model: 'deepseek/deepseek-v4-pro',
    endpoint: 'OpenRouter',
    inherits: 'deepseek-v4-pro',
    billed: { prompt: 1.74, completion: 3.48 },
    cost: { prompt: 1.0343, completion: 2.0685 },
  },
  {
    model: 'z-ai/glm-5.2',
    endpoint: 'OpenRouter',
    inherits: 'glm-5',
    billed: { prompt: 1, completion: 3.2 },
    cost: { prompt: 0.966, completion: 3.036 },
  },
  {
    model: 'z-ai/glm-5.3',
    endpoint: 'OpenRouter',
    inherits: 'glm-5',
    billed: { prompt: 1, completion: 3.2 },
    cost: { prompt: 1.4, completion: 4.4 },
    note: 'J.A. contract model. Inheritance UNDERcharges by 29% — the drift is not always in the house favour.',
  },
  {
    model: 'z-ai/glm-5.3-flash',
    endpoint: 'OpenRouter',
    inherits: 'glm-5',
    billed: { prompt: 1, completion: 3.2 },
    cost: { prompt: 0.075, completion: 0.25 },
    note: 'The worst case measured: +1233%/+1180% if enabled as-is.',
  },
  {
    model: 'moonshotai/kimi-k2.7-code',
    endpoint: 'OpenRouter',
    inherits: 'moonshot',
    billed: { prompt: 2, completion: 5 },
    cost: { prompt: 0.66, completion: 3.4 },
    note: 'This inheritance already fired in production: 2026-08-16 and 2026-08-26 on LabsChat.Ai, when the hand-copied tokenConfig did not apply.',
  },
  {
    model: 'moonshotai/kimi-k2.6',
    endpoint: 'OpenRouter',
    inherits: 'moonshot',
    billed: { prompt: 2, completion: 5 },
    cost: { prompt: 0.95, completion: 4 },
  },
  {
    model: 'minimax/minimax-m3',
    endpoint: 'OpenRouter',
    inherits: 'minimax',
    billed: { prompt: 0.3, completion: 1.2 },
    cost: { prompt: 0.3, completion: 1.2 },
    note: 'Inherited and correct — by luck, not by design. Still a gap: the neighbour can be repriced at any time.',
  },
  {
    model: 'gemini-3-flash-preview',
    endpoint: 'google',
    inherits: 'gemini-3-flash',
    billed: { prompt: 0.5, completion: 3 },
    cost: null, // no public pricing API for Google; read the vendor page
    note: 'The single most used model in the fleet (7,104 completion transactions on J.A. alone). Priced by a neighbour.',
  },
];

/**
 * Tiered pricing: models that bill a higher rate above an input-token
 * threshold, from `premiumTokenValues`. This is a third layer on top of
 * tokenConfig and tokenValues, and it is easy to miss — reading the base rate
 * alone under-reports what a long-context request actually costs.
 */
const PREMIUM_TIERS = [
  {
    model: 'gemini-2.5-pro',
    endpoint: 'google',
    threshold: 200000,
    prompt: 2.5,
    completion: 15,
  },
];

module.exports = { FLEET_MODELS, PRICING_GAPS, PREMIUM_TIERS };
