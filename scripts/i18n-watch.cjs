#!/usr/bin/env node
/*
 * i18n-watch — toda chave usada no código precisa existir em en/translation.json.
 *
 * O merge 0.8.6 SUBSTITUIU os translation.json pelos do upstream: +96 chaves
 * novas, −147 do fork — e o usuário final viu `com_ui_greeting_whats_next`
 * cru na tela. O i18n-parity compara en↔pt-BR (chave ausente nos DOIS passa
 * por ele); este comparador fecha o outro lado: CÓDIGO↔en. Chave usada com
 * literal (t('x') / localize('x') / key: 'com_…') e ausente em en = vermelho.
 *
 * Baseline honesto: varredura por regex pega falsos positivos dinâmicos
 * (t(variavel)); só chaves com_ com prefixo literal são cobertas — as que a
 * UI realmente renderiza. Ausências são listadas com o arquivo que as usa.
 */
const fs = require('fs');
const path = require('path');

const repoRoot = path.join(__dirname, '..');
const en = JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'client/src/locales/en/translation.json'), 'utf8'),
);
const enKeys = new Set(Object.keys(en));

const usados = new Map();
(function walk(dir) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) {
      if (!f.includes('__tests__') && f !== 'locales') {
        walk(p);
      }
      continue;
    }
    if (!['.tsx', '.ts'].includes(path.extname(p)) || p.includes('.spec.')) {
      continue;
    }
    const txt = fs.readFileSync(p, 'utf8');
    for (const m of txt.matchAll(/(?:t|localize)\(\s*'(com_[a-z0-9_]+)'/g)) {
      if (!usados.has(m[1])) {
        usados.set(m[1], p);
      }
    }
    // chaves passadas como dado (greetings, menus): key: 'com_…'
    for (const m of txt.matchAll(/key: '(com_[a-z0-9_]+)'/g)) {
      if (!usados.has(m[1])) {
        usados.set(m[1], p);
      }
    }
  }
})(path.join(repoRoot, 'client/src'));

const faltando = [...usados.entries()]
  .filter(([k]) => !enKeys.has(k))
  .sort(([a], [b]) => a.localeCompare(b));
if (faltando.length > 0) {
  for (const [k, p] of faltando) {
    console.error(`SEM TRADUÇÃO: ${k} ← ${path.relative(repoRoot, p)}`);
  }
  console.error(
    `\ni18n-watch: ${faltando.length} chave(s) usada(s) no código e ausente(s) em en — a classe do merge 0.8.6 (chaves cruas na tela do usuário).`,
  );
  process.exit(1);
}
console.log(
  `i18n-watch: ${usados.size} chaves com_* usadas no código, todas definidas em en (${enKeys.size} chaves)`,
);
