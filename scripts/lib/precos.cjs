const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const tabela = require('../sentinelas/fixtures/precos.json');
function validarTabela() {
  const source = fs.readFileSync(
    path.join(__dirname, '../../packages/data-schemas/src/methods/tx.ts'),
  );
  if (crypto.createHash('sha256').update(source).digest('hex') !== tabela.sha256)
    throw new Error('Snapshot de preços desatualizado; executar node scripts/matriz-precos.cjs.');
}
/** Same longest substring/tie ordering as billing, no default rate or guessed aliases. */
function precoDoModelo(model, at = Date.now()) {
  let key;
  for (const candidate of Object.keys(tabela.tokenValues).reverse())
    if (model?.includes(candidate) && (!key || candidate.length > key.length)) key = candidate;
  if (!key) return null;
  let rate = tabela.tokenValues[key];
  for (const step of [...(tabela.datedTokenValues[key] ?? [])].sort(
    (a, b) => Date.parse(a.from) - Date.parse(b.from),
  ))
    if (Date.parse(step.from) <= at) rate = step;
  const premium = tabela.premiumTokenValues[key];
  if (premium && 8192 > premium.threshold) rate = premium;
  if (rate.prompt === 6 && rate.completion === 6) return null;
  return { prompt: rate.prompt, completion: rate.completion };
}
// Four inferences; reserve 20 queries/reads each, never subtract shared free allowances.
function reservaBusca(spec) {
  const name = `${spec.preset?.endpoint} ${spec.preset?.model}`.toLowerCase();
  const rates = tabela.toolCallValues;
  if (/gemini|google|vertex/.test(name)) return (4 * 20 * rates.google.grounding_query) / 1e6;
  if (/sabia|maritaca/.test(name))
    return (4 * 20 * (rates.maritaca.web_search_call + rates.maritaca.page_read)) / 1e6;
  if (/claude|anthropic/.test(name)) return (4 * 20 * rates.anthropic.web_search_call) / 1e6;
  if (/grok|xai/.test(name)) return (4 * 20 * rates.xai.web_search_call) / 1e6;
  return (4 * 20 * rates.openai.web_search_call) / 1e6;
}
module.exports = { validarTabela, precoDoModelo, reservaBusca };
