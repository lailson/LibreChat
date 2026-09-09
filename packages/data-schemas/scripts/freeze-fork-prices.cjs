#!/usr/bin/env node
/**
 * Freeze a price table from a git ref into a parity fixture.
 *
 *     node packages/data-schemas/scripts/freeze-fork-prices.cjs v0.2.10
 *     node packages/data-schemas/scripts/freeze-fork-prices.cjs v0.8.5-rc1 --base 0.8.5-rc1
 *
 * The first form reads `api/models/tx.js` at a 0.8.4-base release tag and
 * writes `fork-prices-<version>.json`. The second reads
 * `packages/data-schemas/src/methods/tx.ts` at any ref of a 0.8.5 base and
 * writes `base-prices-<label>.json` — the "base ⊆ result" half of the parity
 * suite. It exists because the base fixture was first produced by hand from a
 * worktree, and a fixture only its author can regenerate is the defect
 * 19d6638ff fixed for the fork one.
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

const [ref, flag, label] = process.argv.slice(2);
if (!ref) {
  console.error('usage: freeze-fork-prices.cjs <release tag> | <ref> --base <label>');
  process.exit(1);
}

const baseMode = flag === '--base';
if (baseMode) {
  if (!label || !/^[0-9A-Za-z][0-9A-Za-z.-]*$/.test(label)) {
    console.error(`--base needs a label for the file name, like 0.8.5-rc1; got ${label}`);
    process.exit(1);
  }
  // The ref reaches git as a positional; one starting with `-` would be read
  // as an option (`--output=<dir>` made `git show` try to WRITE the fixture
  // path). `--end-of-options` below is the second lock on the same door.
  if (/^-/.test(ref)) {
    console.error(`a ref cannot start with '-'; got ${ref}`);
    process.exit(1);
  }
} else if (flag !== undefined) {
  console.error(`unknown argument ${flag}; the only flag is --base <label>`);
  process.exit(1);
} else if (!/^v\d+\.\d+\.\d+$/.test(ref)) {
  console.error(`ref must be a release tag like v0.2.10, got ${ref}`);
  process.exit(1);
}

if (baseMode) {
  freezeBase(ref, label);
} else {
  freezeFork(ref);
}

/**
 * The 0.8.5 table is TypeScript with no runtime imports — interfaces and
 * three exported objects. Transpile it and evaluate; the same `Module` trick
 * as the fork path, without the stub because there is nothing to stub.
 */
function freezeBase(ref, label) {
  const file = 'packages/data-schemas/src/methods/tx.ts';
  // `source` records the COMMIT, not the ref as typed: the parity spec pins
  // that string, and the same table reached as `HEAD`, a branch name or the
  // full hash would otherwise regenerate a byte-different fixture over
  // identical data and fail a correct regeneration.
  let commit;
  try {
    commit = execFileSync(
      'git',
      ['rev-parse', '--short=9', '--verify', '--end-of-options', `${ref}^{commit}`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
  } catch {
    console.error(`${ref} does not name a commit`);
    process.exit(1);
  }
  let src;
  try {
    src = execFileSync('git', ['show', '--end-of-options', `${commit}:${file}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    console.error(`cannot read ${file} at ${commit} — is it a 0.8.5-base ref?`);
    process.exit(1);
  }
  const ts = require('typescript');
  const { outputText, diagnostics } = ts.transpileModule(src, {
    reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  // transpileModule emits through syntax errors and hands them back as
  // diagnostics; a table half-parsed would be written as if whole.
  if (diagnostics && diagnostics.length) {
    for (const d of diagnostics) {
      console.error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    }
    console.error(`${file} at ${commit} did not transpile cleanly; refusing to write`);
    process.exit(1);
  }
  // The invariant is "nothing to resolve at runtime", tested on the OUTPUT:
  // `import type` is erased and harmless, while `export … from` or a bare
  // `require(` would survive to die under `m.paths = []` with a path in /tmp
  // as the only clue.
  if (/\brequire\(/.test(outputText)) {
    console.error(`${file} at ${commit} requires other modules now; this evaluator assumes none`);
    process.exit(1);
  }
  const m = new Module('tx');
  m.paths = [];
  m._compile(outputText, '/tmp/freeze-base-prices.js');
  write(m.exports, `${commit} ${file}`, `base-prices-${label}.json`);
}

function freezeFork(ref) {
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

  // Named after the ref. A fixed name with a variable ref meant regenerating from
  // a different tag silently overwrote a file whose name still claimed the old
  // one, with only the `source` field telling the truth.
  write(m.exports, `${ref} api/models/tx.js`, `fork-prices-${ref.slice(1)}.json`);
}

function write(exports, source, name) {
  // premiumTokenValues too: getMultiplier consults it BEFORE tokenValues, so a
  // port that drops `gemini-2.5-pro` there halves the price above the premium
  // threshold while every base prompt/completion pair stays identical — green
  // tests, half the invoice.
  const { tokenValues, cacheTokenValues, premiumTokenValues } = exports;
  const faltando = ['tokenValues', 'cacheTokenValues', 'premiumTokenValues'].filter(
    (t) => !exports[t],
  );
  if (faltando.length) {
    console.error(
      `${source} does not export ${faltando.join(', ')}; exports:`,
      Object.keys(exports),
    );
    process.exit(1);
  }

  const out = path.join(__dirname, '..', 'src', 'methods', '__fixtures__', name);
  fs.writeFileSync(
    out,
    JSON.stringify({ source, tokenValues, cacheTokenValues, premiumTokenValues }, null, 2) + '\n',
  );
  console.log(
    `${out}: ${Object.keys(tokenValues).length} prices, ` +
      `${Object.keys(cacheTokenValues).length} cache twins, ` +
      `${Object.keys(premiumTokenValues).length} premium`,
  );
}
