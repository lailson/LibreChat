#!/usr/bin/env node
// labschat i18n parity gate.
// FAIL when pt-BR has keys absent from en (dead/stale keys).
// WARN when en has keys absent from pt-BR (untranslated; filled by the sync agent later).
// Usage: node scripts/i18n-parity.js

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const EN = path.join(ROOT, 'client/src/locales/en/translation.json');
const PT = path.join(ROOT, 'client/src/locales/pt-BR/translation.json');

const flatten = (obj, prefix = '') =>
  Object.entries(obj).reduce((keys, [k, v]) => {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return keys.concat(flatten(v, key));
    }
    keys.push(key);
    return keys;
  }, []);

const load = (file) => {
  const raw = fs.readFileSync(file, 'utf8');
  return new Set(flatten(JSON.parse(raw)));
};

const en = load(EN);
const pt = load(PT);

const extraInPt = [...pt].filter((k) => !en.has(k)).sort();
const missingInPt = [...en].filter((k) => !pt.has(k)).sort();

if (missingInPt.length) {
  console.log(`::warning::${missingInPt.length} en key(s) untranslated in pt-BR (non-blocking):`);
  for (const k of missingInPt) {
    console.log(`  - ${k}`);
  }
}

if (extraInPt.length) {
  console.log(`::error::${extraInPt.length} pt-BR key(s) not present in en (remove or add to en):`);
  for (const k of extraInPt) {
    console.log(`  + ${k}`);
  }
  process.exit(1);
}

console.log(
  `i18n parity OK — no stale pt-BR keys. (${en.size} en keys, ${missingInPt.length} awaiting pt-BR translation)`,
);
