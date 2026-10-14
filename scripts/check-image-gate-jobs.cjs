#!/usr/bin/env node
// The release gate's job rule, in one place. labschat-image's gate requires a
// fixed list of labschat-ci jobs by exact name (REQUIRED_JOBS) and holds every
// job that matches GATED_PATTERN to `success`. Three callers share this file
// so the rule cannot drift into copies:
//
//   node scripts/check-image-gate-jobs.cjs
//     guard (labschat-ci `lint`, local-ci): REQUIRED_JOBS and the jobs
//     labschat-ci.yml defines must agree.
//   node scripts/check-image-gate-jobs.cjs verdict <run-id> [--image <file>]
//     one labschat-ci run, its jobs JSON on stdin: required jobs present, none
//     skipped, all success. The gate passes the list and pattern in env; the
//     pre-push tag check reads them from the tagged commit's labschat-image.yml.
//
// The list is kept by hand on purpose. Deriving it from labschat-ci.yml would
// let a commit that deletes a suite also delete the requirement.
//
// It refuses what it does not model with certainty rather than imitating
// GitHub: a pattern beyond `^Literal ` alternatives, a matrix that mixes axes
// with `include`, object values, an `exclude` on a non-axis key, a matrix job
// whose name does not use the matrix (GitHub's automatic `(a, b)` suffix).
// js-yaml is loaded only when a YAML file is read: the gate job has no
// node_modules and does not need it.

const fs = require('fs');
const path = require('path');

const WORKFLOWS_DIR = path.resolve(__dirname, '..', '.github', 'workflows');
const yaml = () => require('js-yaml');

/** `^Tests |^Build ` -> ['Tests ', 'Build ']; anything richer is refused. */
function parsePattern(pattern) {
  const parts = typeof pattern === 'string' ? pattern.split('|') : [];
  if (parts.length === 0 || !parts.every((p) => /^\^[A-Za-z0-9 _:-]+$/.test(p))) {
    throw new Error(
      `GATED_PATTERN must be \`^Literal \` alternatives joined by \`|\` (letters, digits, space, _:-); got ${JSON.stringify(pattern)}`,
    );
  }
  return parts.map((p) => p.slice(1));
}

const gatedBy = (prefixes) => (name) => prefixes.some((p) => name.startsWith(p));

const listOf = (text) =>
  String(text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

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

/** Every job name labschat-ci.yml produces, matrix legs expanded. */
function ciJobNamesOf(ci) {
  if (!ci?.jobs || typeof ci.jobs !== 'object') {
    throw new Error('labschat-ci.yml has no `jobs` mapping');
  }
  const names = [];
  for (const [id, job] of Object.entries(ci.jobs)) {
    // GitHub names an unnamed job by its id.
    const name = String(job?.name ?? id);
    const matrix = job?.strategy?.matrix;
    if (matrix === undefined) {
      if (name.includes('${{')) {
        throw new Error(`job \`${id}\`: cannot resolve the expression in "${name}"`);
      }
      names.push(name);
      continue;
    }
    if (!/\$\{\{\s*matrix\./.test(name)) {
      throw new Error(
        `job \`${id}\`: matrix job whose name does not use the matrix (GitHub appends "(a, b)") — not modeled; name it with \${{ matrix.<key> }}`,
      );
    }
    for (const leg of legsOf(id, matrix)) {
      const out = name.replace(/\$\{\{\s*matrix\.([A-Za-z0-9_-]+)\s*\}\}/g, (whole, key) => {
        if (!(key in leg)) {
          throw new Error(`job \`${id}\`: "${name}" uses matrix.${key}, absent from a leg`);
        }
        return String(leg[key]);
      });
      if (out.includes('${{')) {
        throw new Error(`job \`${id}\`: cannot resolve the expression in "${name}"`);
      }
      names.push(out);
    }
  }
  return names;
}

/** Guard: `{ problems, required }`; no problems means the list and the CI agree. */
function compare(imageYml, ciYml) {
  const { required, prefixes } = gateOf(yaml().load(imageYml));
  const gated = gatedBy(prefixes);
  const defined = ciJobNamesOf(yaml().load(ciYml)).filter(gated);
  const problems = [];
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

/**
 * Gate rule for one run. Order matters: a matrix skipped by the paths filter
 * comes back as ONE job with the raw `matrix.*` name and no legs, so checking
 * missing first would call a skipped suite "missing".
 */
function verdictOf(jobs, required, prefixes) {
  if (required.length === 0) {
    return { error: 'REQUIRED_JOBS is empty — refusing to gate on nothing.' };
  }
  const gated = gatedBy(prefixes);
  const held = jobs.filter((j) => required.includes(j.name) || gated(j.name));
  const skipped = held.filter((j) => j.conclusion === 'skipped').map((j) => j.name);
  const bad = held
    .filter((j) => j.conclusion !== 'success' && j.conclusion !== 'skipped')
    .map((j) => `${j.name} (${j.conclusion ?? 'unfinished'})`);
  const missing = required.filter((n) => !jobs.some((j) => j.name === n));
  if (skipped.length) {
    return {
      error: `suite(s) skipped by the paths filter: ${skipped.join(', ')}. The release commit must touch the paths that run them (api/, client/, packages/) — a tag requires the FULL suite on this SHA (skipped=0).`,
    };
  }
  if (bad.length) {
    return {
      error: `test/build job(s) not green: ${bad.join(', ')}. A tag requires the FULL suite on this SHA.`,
    };
  }
  if (missing.length) {
    return {
      error: `missing required job(s): ${missing.join(', ')}. A tag requires the FULL suite on this SHA; if labschat-ci renamed them, update REQUIRED_JOBS.`,
    };
  }
  return {
    ok: `${required.length} required job(s) present; ${held.length} test/build job(s) checked, all success, 0 skipped`,
  };
}

function mainGuard() {
  const read = (f) => fs.readFileSync(path.join(WORKFLOWS_DIR, f), 'utf8');
  const { problems, required } = compare(read('labschat-image.yml'), read('labschat-ci.yml'));
  if (problems.length) {
    console.log(`::error::labschat-image's REQUIRED_JOBS and labschat-ci.yml disagree:`);
    for (const p of problems) {
      console.log(`  - ${p}`);
    }
    console.log(
      'Update REQUIRED_JOBS in labschat-image.yml in the same commit that changes the jobs.',
    );
    return 1;
  }
  console.log(
    `OK — labschat-image REQUIRED_JOBS matches labschat-ci.yml's ${required.length} gated job(s).`,
  );
  return 0;
}

function mainVerdict(args) {
  const [rid, flag, file] = args;
  if (!rid || (flag !== undefined && (flag !== '--image' || !file))) {
    throw new Error('usage: verdict <run-id> [--image <labschat-image.yml>]');
  }
  const { required, prefixes } = flag
    ? gateOf(yaml().load(fs.readFileSync(file, 'utf8')))
    : {
        required: listOf(process.env.REQUIRED_JOBS),
        prefixes: parsePattern(process.env.GATED_PATTERN),
      };
  const jobs = JSON.parse(fs.readFileSync(0, 'utf8'))?.jobs;
  if (!Array.isArray(jobs)) {
    throw new Error(`run ${rid}: the jobs response has no \`jobs\` list`);
  }
  const v = verdictOf(jobs, required, prefixes);
  if (v.error) {
    console.log(`::error::run ${rid}: ${v.error}`);
    return 1;
  }
  console.log(`run ${rid}: ${v.ok}`);
  return 0;
}

if (require.main === module) {
  try {
    const [mode, ...rest] = process.argv.slice(2);
    if (mode !== undefined && mode !== 'verdict') {
      throw new Error(
        `unknown mode "${mode}"; use no argument, or: verdict <run-id> [--image <file>]`,
      );
    }
    process.exit(mode === 'verdict' ? mainVerdict(rest) : mainGuard());
  } catch (err) {
    console.log(`::error::check-image-gate-jobs: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { parsePattern, gateOf, ciJobNamesOf, compare, verdictOf };
