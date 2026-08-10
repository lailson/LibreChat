#!/usr/bin/env node
// labschat i18n parity gate.
// FAIL when any locale value is broken: null, empty string, whitespace-only
// string, empty object, or empty array (fill them in or omit the key).
// FAIL when pt-BR has keys absent from en (dead/stale keys).
// WARN when en has keys absent from pt-BR (untranslated; filled by the sync agent later).
// Broken-value check runs across every locale under client/src/locales, not just en/pt-BR.
// Usage: node scripts/i18n-parity.js

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const LOCALES_DIR = path.join(ROOT, 'client/src/locales');
const EN = path.join(LOCALES_DIR, 'en/translation.json');
const PT = path.join(LOCALES_DIR, 'pt-BR/translation.json');

const isBrokenValue = (v) => {
  if (v === null || v === '' || (typeof v === 'string' && v.trim() === '')) {
    return true;
  }
  if (Array.isArray(v) && v.length === 0) {
    return true;
  }
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0;
};

const flatten = (obj, prefix = '', broken = []) =>
  Object.entries(obj).reduce((keys, [k, v]) => {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0) {
      return keys.concat(flatten(v, key, broken));
    }
    if (isBrokenValue(v)) {
      broken.push(key);
    }
    keys.push(key);
    return keys;
  }, []);

const load = (file) => {
  const raw = fs.readFileSync(file, 'utf8');
  const broken = [];
  const keys = new Set(flatten(JSON.parse(raw), '', broken));
  return { keys, broken };
};

const en = load(EN);
const pt = load(PT);

const broken = [...en.broken.map((k) => `en:${k}`), ...pt.broken.map((k) => `pt-BR:${k}`)];

for (const entry of fs.readdirSync(LOCALES_DIR, { withFileTypes: true })) {
  if (!entry.isDirectory()) {
    continue;
  }
  const file = path.join(LOCALES_DIR, entry.name, 'translation.json');
  if (!fs.existsSync(file)) {
    continue;
  }
  const locale = load(file);
  for (const k of locale.broken) {
    broken.push(`${entry.name}:${k}`);
  }
}

const sorted = [...new Set(broken)].sort();

if (sorted.length) {
  console.log(
    `::error::${sorted.length} locale value(s) are broken (null, empty, whitespace-only, empty object/array — fill them in or omit the key):`,
  );
  for (const b of sorted) {
    console.log(`  - ${b}`);
  }
  process.exit(1);
}

const extraInPt = [...pt.keys].filter((k) => !en.keys.has(k)).sort();
const missingInPt = [...en.keys].filter((k) => !pt.keys.has(k)).sort();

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
  `i18n parity OK — no stale pt-BR keys, no broken values. (${en.keys.size} en keys, ${missingInPt.length} awaiting pt-BR translation)`,
);
