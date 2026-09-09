#!/usr/bin/env node
/**
 * Freeze the fork's price table from a git ref into the parity fixture.
 *
 *     node packages/data-schemas/scripts/freeze-fork-prices.cjs v0.2.10
 *
 * `.cjs`, not `.js`: this package declares `"type": "module"`, so a `.js` file
 * using `require` dies on its first line. The documented way to regenerate the
 * fixture was dead from the moment it was written.
 *
 * The table lives in `api/models/tx.js` on the 0.8.4 base and moved into this
 * package on 0.8.5, so the two cannot be compared by reading one file. This
 * evaluates the old module with its single external dependency stubbed — those
 * two helpers are used at lookup time and take no part in building the tables.
 *
 * The ref is an argument and not `main` on purpose: a moving baseline makes the
 * suite describe a combination no client runs. Pass the released tag the lab
 * image is being built from.
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { execFileSync } = require('child_process');

const ref = process.argv[2];
if (!ref) {
  console.error('usage: freeze-fork-prices.js <git ref>');
  process.exit(1);
}

if (!/^v\d+\.\d+\.\d+$/.test(ref)) {
  console.error(`ref must be a release tag like v0.2.10, got ${ref}`);
  process.exit(1);
}

let src;
try {
  // execFileSync, not execSync: the ref reaches git as an argument rather than
  // as shell text.
  src = execFileSync('git', ['show', `${ref}:api/models/tx.js`], { encoding: 'utf8' });
} catch {
  console.error(`cannot read api/models/tx.js at ${ref} — is it a 0.8.4-base ref?`);
  process.exit(1);
}

const antes = src;
src = src.replace(
  "const { matchModelName, findMatchingPattern } = require('@librechat/api');",
  'const matchModelName = () => null, findMatchingPattern = () => null;',
);
// A silent no-op here would leave the require in place, and the failure would
// surface as MODULE_NOT_FOUND naming a package rather than this line.
if (src === antes) {
  console.error(`the @librechat/api import line changed shape at ${ref}; update the stub`);
  process.exit(1);
}

const m = new Module('tx');
m.paths = [];
m._compile(src, '/tmp/freeze-fork-prices.js');

// premiumTokenValues too: getMultiplier consults it BEFORE tokenValues, so a
// port that drops `gemini-2.5-pro` there halves the price above the premium
// threshold while every base prompt/completion pair stays identical — green
// tests, half the invoice.
const { tokenValues, cacheTokenValues, premiumTokenValues } = m.exports;
const faltando = ['tokenValues', 'cacheTokenValues', 'premiumTokenValues'].filter(
  (t) => !m.exports[t],
);
if (faltando.length) {
  console.error(
    `tx.js at ${ref} does not export ${faltando.join(', ')}; exports:`,
    Object.keys(m.exports),
  );
  process.exit(1);
}

// Named after the ref. A fixed name with a variable ref meant regenerating from
// a different tag silently overwrote a file whose name still claimed the old
// one, with only the `source` field telling the truth.
const out = path.join(
  __dirname,
  '..',
  'src',
  'methods',
  '__fixtures__',
  `fork-prices-${ref.slice(1)}.json`,
);
fs.writeFileSync(
  out,
  JSON.stringify(
    { source: `${ref} api/models/tx.js`, tokenValues, cacheTokenValues, premiumTokenValues },
    null,
    2,
  ) + '\n',
);
console.log(
  `${out}: ${Object.keys(tokenValues).length} prices, ` +
    `${Object.keys(cacheTokenValues).length} cache twins, ` +
    `${Object.keys(premiumTokenValues).length} premium`,
);
