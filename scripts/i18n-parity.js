#!/usr/bin/env node
// labschat i18n parity gate.
// FAIL when an en or pt-BR value is broken: null, empty string, whitespace-only
// string, empty object, or empty array (fill them in or omit the key).
// FAIL when an en or pt-BR value is an upstream placeholder sentinel literal
// ("something needs to go here. was empty" family) — a dead translation that
// must be replaced with a real value.
// WARN when a non en/pt-BR locale carries a broken value or a sentinel literal
// (upstream-managed; the sync agent fills them, so they are not this gate's to
// block — hard-failing on them would stall unrelated PRs on the next upstream sync).
// FAIL when pt-BR has keys absent from en (dead/stale keys).
// WARN when en has keys absent from pt-BR (untranslated; filled by the sync agent later).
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
const upstreamSentinel = [];
const upstreamBroken = [];

for (const entry of fs.readdirSync(LOCALES_DIR, { withFileTypes: true })) {
  if (!entry.isDirectory()) {
    continue;
  }
  const file = path.join(LOCALES_DIR, entry.name, 'translation.json');
  if (!fs.existsSync(file)) {
    continue;
  }
  const locale = load(file);
  if (OWNED_LOCALES.has(entry.name)) {
    for (const k of locale.broken) {
      broken.push(`${entry.name}:${k}`);
    }
  } else {
    for (const k of locale.broken) {
      upstreamBroken.push(`${entry.name}:${k}`);
    }
    for (const k of locale.sentinel) {
      upstreamSentinel.push(`${entry.name}:${k}`);
    }
  }
}

const sorted = [...new Set(broken)].sort();

if (sorted.length) {
  console.log(
    `::error::${sorted.length} en/pt-BR value(s) are broken (null, empty, whitespace-only, empty object/array — fill them in or omit the key):`,
  );
  for (const b of sorted) {
    console.log(`  - ${b}`);
  }
  process.exit(1);
}

const ownedSentinelSorted = [...new Set(ownedSentinel)].sort();
if (ownedSentinelSorted.length) {
  console.log(
    `::error::${ownedSentinelSorted.length} en/pt-BR value(s) are upstream placeholder sentinels (dead translation — replace with a real value):`,
  );
  for (const s of ownedSentinelSorted) {
    console.log(`  - ${s}`);
  }
  process.exit(1);
}

if (upstreamBroken.length || upstreamSentinel.length) {
  const upstreamBrokenSorted = [...new Set(upstreamBroken)].sort();
  const upstreamSentinelSorted = [...new Set(upstreamSentinel)].sort();
  console.log(
    `::warning::${upstreamBrokenSorted.length} broken value(s) and ${upstreamSentinelSorted.length} sentinel value(s) in non en/pt-BR locales (upstream-managed, non-blocking):`,
  );
  for (const b of upstreamBrokenSorted) {
    console.log(`  - broken: ${b}`);
  }
  for (const s of upstreamSentinelSorted) {
    console.log(`  - sentinel: ${s}`);
  }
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
  `i18n parity OK — no stale pt-BR keys, no broken or sentinel values in en/pt-BR. (${en.keys.size} en keys, ${missingInPt.length} awaiting pt-BR translation)`,
);
