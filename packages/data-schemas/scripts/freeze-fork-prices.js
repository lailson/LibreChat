#!/usr/bin/env node
/**
 * Freeze the fork's price table from a git ref into the parity fixture.
 *
 *     node packages/data-schemas/scripts/freeze-fork-prices.js v0.2.10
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
const { execSync } = require('child_process');

const ref = process.argv[2];
if (!ref) {
  console.error('usage: freeze-fork-prices.js <git ref>');
  process.exit(1);
}

let src;
try {
  src = execSync(`git show ${ref}:api/models/tx.js`, { encoding: 'utf8' });
} catch {
  console.error(`cannot read api/models/tx.js at ${ref} — is it a 0.8.4-base ref?`);
  process.exit(1);
}

src = src.replace(
  "const { matchModelName, findMatchingPattern } = require('@librechat/api');",
  'const matchModelName = () => null, findMatchingPattern = () => null;',
);

const m = new Module('tx');
m.paths = [];
m._compile(src, '/tmp/freeze-fork-prices.js');

const { tokenValues, cacheTokenValues } = m.exports;
if (!tokenValues || !cacheTokenValues) {
  console.error('tx.js at that ref does not export both tables; exports:', Object.keys(m.exports));
  process.exit(1);
}

const out = path.join(__dirname, '..', 'src', 'methods', '__fixtures__', 'fork-prices-0.2.10.json');
fs.writeFileSync(
  out,
  JSON.stringify({ source: `${ref} api/models/tx.js`, tokenValues, cacheTokenValues }, null, 2) +
    '\n',
);
console.log(
  `${out}: ${Object.keys(tokenValues).length} prices, ${Object.keys(cacheTokenValues).length} cache twins`,
);
