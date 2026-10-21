#!/usr/bin/env node
/**
 * Recusa (saída 2) alvo fora da forma canônica antes de o smoke começar. A URL
 * é a chave do grupo de concurrency do labschat-browser-smoke.yml, e o Actions
 * não a normaliza: `https://App.labschat.ai/` e `https://app.labschat.ai`
 * cairiam em grupos diferentes e rodariam juntas na mesma conta de smoke. O
 * gate e o cron mandam a forma canônica; isto só pega dispatch à mão
 * malformado. Vazio é o padrão do workflow, que é canônico.
 *
 *   URL_ALVO=https://app.labschat.ai node scripts/smoke-url.cjs
 */
const { motivoUrlNaoCanonica } = require('./lib/smoke.cjs');

const motivo = motivoUrlNaoCanonica(process.env.URL_ALVO || 'https://app.labschat.ai');
if (motivo) {
  console.error(`smoke-url: ${motivo} — dispare de novo com a forma canônica`);
  process.exitCode = 2;
}
