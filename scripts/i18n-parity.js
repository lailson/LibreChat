#!/usr/bin/env node
// labschat i18n parity gate.
// FAIL when an en or pt-BR value is broken: null, empty string, whitespace-only
// string, empty object, or empty array (fill them in or omit the key).
// FAIL when an en or pt-BR value is an upstream placeholder sentinel literal
// ("something needs to go here. was empty" family) — a dead translation that
// must be replaced with a real value.
// FAIL when a non en/pt-BR locale carries a broken value (null/empty) — a
// silent blank in the shipped bundle; fill it in or omit the key.
// WARN when a non en/pt-BR locale carries a sentinel literal (a visible
// placeholder, clearly not final — informational, non-blocking).
// FAIL when pt-BR has keys absent from en (dead/stale keys).
// WARN when en has keys absent from pt-BR (untranslated).
// All diagnostics print before any exit, so a hard fail never shadows warnings.
// Usage: node scripts/i18n-parity.js

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const LOCALES_DIR = path.join(ROOT, 'client/src/locales');
const EN = path.join(LOCALES_DIR, 'en/translation.json');
const PT = path.join(LOCALES_DIR, 'pt-BR/translation.json');
const OWNED_LOCALES = new Set(['en', 'pt-BR']);

// Placeholder sentinels left by the upstream i18n tool. The exact literals vary
// by locale; match on the distinctive fragment so we catch all variants.
const SENTINEL_FRAGMENTS = [
  'needs to go here',
  'precisa ir aqui',
  'precisa de ser feito aqui',
  'faut mettre quelque chose',
  'etwas fehlt noch',
];

const isSentinelValue = (v) => {
  if (typeof v !== 'string') {
    return false;
  }
  const normalized = v.toLowerCase().replace(/\s+/g, ' ');
  return SENTINEL_FRAGMENTS.some((f) => normalized.includes(f));
};

const isBrokenValue = (v) => {
  if (v === null || v === '' || (typeof v === 'string' && v.trim() === '')) {
    return true;
  }
  if (Array.isArray(v) && v.length === 0) {
    return true;
  }
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0;
};

const flatten = (obj, prefix = '', broken = [], sentinel = []) =>
  Object.entries(obj).reduce((keys, [k, v]) => {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0) {
      return keys.concat(flatten(v, key, broken, sentinel));
    }
    if (isSentinelValue(v)) {
      sentinel.push(key);
    } else if (isBrokenValue(v)) {
      broken.push(key);
    }
    keys.push(key);
    return keys;
  }, []);

const load = (file) => {
  const raw = fs.readFileSync(file, 'utf8');
  const broken = [];
  const sentinel = [];
  const keys = new Set(flatten(JSON.parse(raw), '', broken, sentinel));
  return { keys, broken, sentinel };
};

const en = load(EN);
const pt = load(PT);

const broken = [...en.broken.map((k) => `en:${k}`), ...pt.broken.map((k) => `pt-BR:${k}`)];
const ownedSentinel = [
  ...en.sentinel.map((k) => `en:${k}`),
  ...pt.sentinel.map((k) => `pt-BR:${k}`),
];
const upstreamBroken = [];
const upstreamSentinel = [];

for (const entry of fs.readdirSync(LOCALES_DIR, { withFileTypes: true })) {
  if (!entry.isDirectory() || OWNED_LOCALES.has(entry.name)) {
    continue;
  }
  const file = path.join(LOCALES_DIR, entry.name, 'translation.json');
  if (!fs.existsSync(file)) {
    continue;
  }
  const locale = load(file);
  for (const k of locale.broken) {
    upstreamBroken.push(`${entry.name}:${k}`);
  }
  for (const k of locale.sentinel) {
    upstreamSentinel.push(`${entry.name}:${k}`);
  }
}

const sortedBroken = [...new Set(broken)].sort();
const sortedOwnedSentinel = [...new Set(ownedSentinel)].sort();
const sortedUpstreamBroken = [...new Set(upstreamBroken)].sort();
const sortedUpstreamSentinel = [...new Set(upstreamSentinel)].sort();

const errors = [];
const warnings = [];

if (sortedBroken.length) {
  errors.push(
    `::error::${sortedBroken.length} en/pt-BR value(s) are broken (null, empty, whitespace-only, empty object/array — fill them in or omit the key):`,
  );
  for (const b of sortedBroken) {
    errors.push(`  - ${b}`);
  }
}

if (sortedOwnedSentinel.length) {
  errors.push(
    `::error::${sortedOwnedSentinel.length} en/pt-BR value(s) are upstream placeholder sentinels (dead translation — replace with a real value):`,
  );
  for (const s of sortedOwnedSentinel) {
    errors.push(`  - ${s}`);
  }
}

if (sortedUpstreamBroken.length) {
  errors.push(
    `::error::${sortedUpstreamBroken.length} broken value(s) in non en/pt-BR locales (silent blank — fill them in or omit the key):`,
  );
  for (const b of sortedUpstreamBroken) {
    errors.push(`  - ${b}`);
  }
}

if (sortedUpstreamSentinel.length) {
  warnings.push(
    `::warning::${sortedUpstreamSentinel.length} sentinel value(s) in non en/pt-BR locales (visible placeholder, non-blocking):`,
  );
  for (const s of sortedUpstreamSentinel) {
    warnings.push(`  - ${s}`);
  }
}

const extraInPt = [...pt.keys].filter((k) => !en.keys.has(k)).sort();
const missingInPt = [...en.keys].filter((k) => !pt.keys.has(k)).sort();

if (missingInPt.length) {
  warnings.push(`::warning::${missingInPt.length} en key(s) untranslated in pt-BR (non-blocking):`);
  for (const k of missingInPt) {
    warnings.push(`  - ${k}`);
  }
}

if (extraInPt.length) {
  errors.push(`::error::${extraInPt.length} pt-BR key(s) not present in en (remove or add to en):`);
  for (const k of extraInPt) {
    errors.push(`  + ${k}`);
  }
}

for (const w of warnings) {
  console.log(w);
}
for (const e of errors) {
  console.log(e);
}

if (errors.length) {
  process.exit(1);
}

console.log(
  `i18n parity OK — no stale pt-BR keys, no broken or sentinel values in en/pt-BR, no broken values in other locales. (${en.keys.size} en keys, ${missingInPt.length} awaiting pt-BR translation)`,
);
