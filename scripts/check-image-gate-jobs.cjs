#!/usr/bin/env node
// labschat guard: the release gate in labschat-image.yml requires a fixed list
// of labschat-ci jobs by exact name (REQUIRED_JOBS) and holds every job that
// matches GATED_PATTERN to `success` (the rule itself is
// scripts/image-gate-verdict.cjs). This keeps the list and the jobs
// labschat-ci.yml defines in agreement, in the same commit that changes either.
//
//   node scripts/check-image-gate-jobs.cjs                guard
//   node scripts/check-image-gate-jobs.cjs env-of <file>  REQUIRED_JOBS and
//     GATED_PATTERN of that labschat-image.yml, as JSON (the pre-push tag
//     check reads the tagged commit's)
//
// The list is kept by hand on purpose. Deriving it from labschat-ci.yml would
// let a commit that deletes a suite also delete the requirement.
//
// It refuses what it does not model with certainty rather than imitating
// GitHub: a matrix that mixes axes with `include`, object values, an `exclude`
// on a non-axis key, a matrix job whose name does not use the matrix (GitHub's
// automatic `(a, b)` suffix), a job that calls a reusable workflow (`uses:`,
// whose jobs come back under other names). And it refuses `continue-on-error`
// on a gated job or any of its steps: that turns a failing suite green.
// Needs js-yaml, so it runs where js-yaml resolves: labschat-ci's `lint` job
// (node_modules) and labschat-image's `gate-guard` job (only js-yaml, through
// NODE_PATH; isolated: no token that can push).

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const { parsePattern, gatedBy, listOf } = require('./image-gate-verdict.cjs');

const WORKFLOWS_DIR = path.resolve(__dirname, '..', '.github', 'workflows');

/** List and pattern from the one step, in any job, whose env has REQUIRED_JOBS. */
function gateOf(image) {
  const steps = Object.values(image?.jobs ?? {}).flatMap((job) => job?.steps ?? []);
  const gates = steps.filter((s) => s?.env && 'REQUIRED_JOBS' in s.env);
  if (gates.length !== 1) {
    throw new Error(`expected exactly one step with env.REQUIRED_JOBS, found ${gates.length}`);
  }
  const { REQUIRED_JOBS: list, GATED_PATTERN: pattern } = gates[0].env;
  if (typeof list !== 'string') {
    throw new Error('env.REQUIRED_JOBS is not a string');
  }
  return { required: listOf(list), prefixes: parsePattern(pattern) };
}

const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);

/** The legs of a matrix, for the shapes modeled with certainty only. */
function legsOf(id, matrix) {
  if (typeof matrix !== 'object' || matrix === null || Array.isArray(matrix)) {
    throw new Error(`job \`${id}\`: matrix is not a literal mapping`);
  }
  const { include, exclude, ...axes } = matrix;
  const axisKeys = Object.keys(axes);
  const scalars = (o) => typeof o === 'object' && o !== null && Object.values(o).every(isScalar);
  if (include !== undefined && axisKeys.length) {
    throw new Error(`job \`${id}\`: matrix mixes axes with \`include\` — not modeled`);
  }
  if (include !== undefined) {
    if (!Array.isArray(include) || include.length === 0 || !include.every(scalars)) {
      throw new Error(`job \`${id}\`: matrix \`include\` must be a list of scalar mappings`);
    }
    if (exclude !== undefined) {
      throw new Error(`job \`${id}\`: \`exclude\` without axes — not modeled`);
    }
    return include;
  }
  for (const key of axisKeys) {
    if (!Array.isArray(axes[key]) || axes[key].length === 0 || !axes[key].every(isScalar)) {
      throw new Error(`job \`${id}\`: matrix axis \`${key}\` must be a list of scalars`);
    }
  }
  if (axisKeys.length === 0) {
    throw new Error(`job \`${id}\`: matrix has no axes and no \`include\``);
  }
  const excl = exclude ?? [];
  if (
    !Array.isArray(excl) ||
    !excl.every((e) => scalars(e) && Object.keys(e).every((k) => axisKeys.includes(k)))
  ) {
    throw new Error(`job \`${id}\`: \`exclude\` must list scalar mappings over the axes only`);
  }
  return axisKeys
    .reduce((acc, key) => acc.flatMap((c) => axes[key].map((v) => ({ ...c, [key]: v }))), [{}])
    .filter((c) => !excl.some((e) => Object.entries(e).every(([k, v]) => c[k] === v)));
}

/** Every job labschat-ci.yml produces, matrix legs expanded: `{ id, name, job }`. */
function ciJobsOf(ci) {
  if (!ci?.jobs || typeof ci.jobs !== 'object') {
    throw new Error('labschat-ci.yml has no `jobs` mapping');
  }
  const out = [];
  for (const [id, job] of Object.entries(ci.jobs)) {
    if (job?.uses !== undefined) {
      throw new Error(
        `job \`${id}\` calls a reusable workflow (uses:) — its jobs' names are not modeled`,
      );
    }
    const names = []; // [name, leg]
    // GitHub names an unnamed job by its id.
    const name = String(job?.name ?? id);
    const matrix = job?.strategy?.matrix;
    if (matrix === undefined) {
      if (name.includes('${{')) {
        throw new Error(`job \`${id}\`: cannot resolve the expression in "${name}"`);
      }
      out.push({ id, name, job });
      continue;
    }
    if (!/\$\{\{\s*matrix\./.test(name)) {
      throw new Error(
        `job \`${id}\`: matrix job whose name does not use the matrix (GitHub appends "(a, b)") — not modeled; name it with \${{ matrix.<key> }}`,
      );
    }
    for (const leg of legsOf(id, matrix)) {
      const legName = name.replace(/\$\{\{\s*matrix\.([A-Za-z0-9_-]+)\s*\}\}/g, (whole, key) => {
        if (!(key in leg)) {
          throw new Error(`job \`${id}\`: "${name}" uses matrix.${key}, absent from a leg`);
        }
        return String(leg[key]);
      });
      if (legName.includes('${{')) {
        throw new Error(`job \`${id}\`: cannot resolve the expression in "${name}"`);
      }
      names.push([legName, leg]);
    }
    out.push(...names.map(([name, leg]) => ({ id, name, job, leg })));
  }
  return out;
}

// Absent or the literal `false` is strict; anything else (true, an expression)
// can let a failing suite read green.
const isLenient = (v) => v !== undefined && v !== false;

// Step conditions in a gated job. These only WIDEN when a step runs, so they
// cannot skip a suite.
const WIDENING_IFS = new Set([
  'always()',
  '${{ always() }}',
  '!cancelled()',
  '${{ !cancelled() }}',
]);
// Narrowing conditions that exist today, exactly, by step name: each skips a
// cache save on non-main refs, never a test. Anything else (`if: false` on a
// test step, say) would let the job end green without running the suite.
const KNOWN_NARROWING_IFS = [['Save MongoDB binary', "github.ref == 'refs/heads/main'"]];

function stepIfProblems(id, job) {
  return (job.steps ?? [])
    .filter((st) => st && st.if !== undefined)
    .filter(
      (st) =>
        !WIDENING_IFS.has(String(st.if).trim()) &&
        !KNOWN_NARROWING_IFS.some(([n, c]) => st.name === n && st.if === c),
    )
    .map(
      (st) =>
        `job \`${id}\` is gated and step "${st.name ?? st.uses ?? st.run}" has if: ${JSON.stringify(st.if)} — a step condition can skip a suite inside a green job`,
    );
}

/** Legs of a gated matrix that run the same suite: `dir` must be unique and equal `label`. */
function legProblems(id, legs) {
  if (!legs.some((l) => l && 'dir' in l)) {
    return [];
  }
  const problems = [];
  const dirs = legs.map((l) => l?.dir);
  for (const l of legs) {
    if (!l || !('dir' in l)) {
      problems.push(`job \`${id}\`: a matrix leg has no \`dir\` while others do`);
    } else if ('label' in l && l.label !== l.dir) {
      problems.push(`job \`${id}\`: leg label "${l.label}" runs dir "${l.dir}"; they must match`);
    }
  }
  const dupes = [...new Set(dirs.filter((d, i) => d !== undefined && dirs.indexOf(d) !== i))];
  if (dupes.length) {
    problems.push(`job \`${id}\`: two legs run the same suite (dir ${dupes.join(', ')})`);
  }
  return problems;
}

/** Guard: `{ problems, required }`; no problems means the list and the CI agree. */
function compare(imageYml, ciYml) {
  const { required, prefixes } = gateOf(yaml.load(imageYml));
  const gated = gatedBy(prefixes);
  const held = ciJobsOf(yaml.load(ciYml)).filter((j) => gated(j.name) || required.includes(j.name));
  const defined = held.map((j) => j.name).filter(gated);
  const problems = [];
  const lenient = new Set(
    held
      .filter(
        ({ job }) =>
          isLenient(job['continue-on-error']) ||
          (job.steps ?? []).some((st) => isLenient(st?.['continue-on-error'])),
      )
      .map((j) => j.id),
  );
  for (const id of lenient) {
    problems.push(
      `job \`${id}\` is gated and sets continue-on-error (job or step): a failing suite would read green`,
    );
  }
  for (const id of new Set(held.map((j) => j.id))) {
    const legs = held.filter((j) => j.id === id);
    problems.push(...stepIfProblems(id, legs[0].job));
    if (legs[0].leg) {
      problems.push(
        ...legProblems(
          id,
          legs.map((j) => j.leg),
        ),
      );
    }
  }
  const dupesOf = (xs) => [...new Set(xs.filter((n, i) => xs.indexOf(n) !== i))];
  if (required.length === 0) {
    problems.push('REQUIRED_JOBS is empty');
  }
  if (dupesOf(required).length) {
    problems.push(`REQUIRED_JOBS lists more than once: ${dupesOf(required).join(', ')}`);
  }
  if (dupesOf(defined).length) {
    problems.push(
      `labschat-ci.yml produces the same gated name twice: ${dupesOf(defined).join(', ')}`,
    );
  }
  for (const n of required) {
    if (!gated(n)) {
      problems.push(`REQUIRED_JOBS names "${n}", which GATED_PATTERN does not match`);
    } else if (!defined.includes(n)) {
      problems.push(`REQUIRED_JOBS names "${n}", which labschat-ci.yml does not define`);
    }
  }
  for (const n of new Set(defined.filter((n) => !required.includes(n)))) {
    problems.push(`labschat-ci.yml defines "${n}", missing from REQUIRED_JOBS`);
  }
  return { problems, required };
}

function mainGuard() {
  const read = (f) => fs.readFileSync(path.join(WORKFLOWS_DIR, f), 'utf8');
  const { problems, required } = compare(read('labschat-image.yml'), read('labschat-ci.yml'));
  if (problems.length) {
    console.log(`::error::labschat-image's gate does not hold over labschat-ci.yml:`);
    for (const p of problems) {
      console.log(`  - ${p}`);
    }
    console.log('Fix labschat-ci.yml, or REQUIRED_JOBS in labschat-image.yml, in the same commit.');
    return 1;
  }
  console.log(
    `OK — labschat-image REQUIRED_JOBS matches labschat-ci.yml's ${required.length} gated job(s).`,
  );
  return 0;
}

function mainEnvOf(file) {
  const { required, prefixes } = gateOf(yaml.load(fs.readFileSync(file, 'utf8')));
  console.log(
    JSON.stringify({
      REQUIRED_JOBS: required.join('\n'),
      GATED_PATTERN: prefixes.map((p) => `^${p}`).join('|'),
    }),
  );
  return 0;
}

if (require.main === module) {
  try {
    const [mode, ...rest] = process.argv.slice(2);
    if (mode === 'env-of' && rest.length === 1) {
      process.exit(mainEnvOf(rest[0]));
    }
    if (mode !== undefined) {
      throw new Error(`unknown mode "${mode}"; use no argument, or: env-of <labschat-image.yml>`);
    }
    process.exit(mainGuard());
  } catch (err) {
    console.log(`::error::check-image-gate-jobs: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { gateOf, ciJobsOf, compare };
