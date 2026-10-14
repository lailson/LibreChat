#!/usr/bin/env node
// labschat guard: the release gate in labschat-image.yml requires a fixed list
// of labschat-ci jobs by exact name (REQUIRED_JOBS). That list and the jobs
// labschat-ci.yml actually defines must agree, or the gate either refuses
// every tag (a job was renamed) or stops requiring a suite (a job was added
// and never listed). This compares the two on every PR, in the same commit
// that changes either side.
//
// The list is kept by hand on purpose. Deriving it from labschat-ci.yml would
// let a commit that deletes a suite also delete the requirement, which is the
// hole the list exists to close.
//
// Which jobs count as gated is not defined here: the gate step's own
// GATED_PATTERN is read and used, so the gate and this check cannot drift.
// Real YAML (js-yaml, already in the root node_modules), so it needs `npm ci`
// — it runs in labschat-ci's `lint` job. Anything it cannot resolve (a matrix
// given as an expression, a name with an expression other than `matrix.*`, a
// missing or duplicated list) is an error, never a guess.

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const WORKFLOWS_DIR = path.resolve(__dirname, '..', '.github', 'workflows');

/** The gate step: the one step, in any job, whose env carries REQUIRED_JOBS. */
function gateOf(image) {
  const steps = Object.values(image?.jobs ?? {}).flatMap((job) => job.steps ?? []);
  const gates = steps.filter((s) => s.env && 'REQUIRED_JOBS' in s.env);
  if (gates.length !== 1) {
    throw new Error(`expected exactly one step with env.REQUIRED_JOBS, found ${gates.length}`);
  }
  const { REQUIRED_JOBS: list, GATED_PATTERN: pattern } = gates[0].env;
  if (typeof list !== 'string' || typeof pattern !== 'string' || pattern === '') {
    throw new Error('the gate step needs env.REQUIRED_JOBS and env.GATED_PATTERN as strings');
  }
  const required = list
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return { required, gated: new RegExp(pattern) };
}

/** GitHub's matrix expansion: axes product, then `exclude`, then `include`. */
function combosOf(jobId, matrix) {
  if (typeof matrix !== 'object' || matrix === null || Array.isArray(matrix)) {
    throw new Error(`job \`${jobId}\`: matrix is not a literal mapping`);
  }
  const { include = [], exclude = [], ...axes } = matrix;
  for (const [key, values] of Object.entries(axes)) {
    if (!Array.isArray(values)) {
      throw new Error(`job \`${jobId}\`: matrix axis \`${key}\` is not a literal list`);
    }
  }
  if (!Array.isArray(include) || !Array.isArray(exclude)) {
    throw new Error(`job \`${jobId}\`: matrix include/exclude is not a literal list`);
  }
  const matches = (combo, partial) =>
    Object.entries(partial).every(([k, v]) => !(k in combo) || combo[k] === v);
  let combos = Object.entries(axes).reduce(
    (acc, [key, values]) => acc.flatMap((c) => values.map((v) => ({ ...c, [key]: v }))),
    Object.keys(axes).length ? [{}] : [],
  );
  combos = combos.filter((c) => !exclude.some((e) => matches(c, e)));
  const base = combos.map((c) => ({ ...c }));
  for (const extra of include) {
    // An include entry extends every original combination it does not
    // contradict on an original axis; if it extends none, it is a new one.
    const axisKeys = Object.keys(axes);
    const targets = base
      .map((c, i) => i)
      .filter((i) =>
        Object.entries(extra).every(([k, v]) => !axisKeys.includes(k) || base[i][k] === v),
      );
    if (axisKeys.length && targets.length) {
      targets.forEach((i) => Object.assign(combos[i], extra));
    } else {
      combos.push({ ...extra });
    }
  }
  return combos;
}

/** Every job name labschat-ci.yml produces, matrix legs expanded. */
function ciJobNamesOf(ci) {
  if (!ci?.jobs || typeof ci.jobs !== 'object') {
    throw new Error('labschat-ci.yml has no `jobs` mapping');
  }
  const names = [];
  for (const [id, job] of Object.entries(ci.jobs)) {
    // GitHub names an unnamed job by its id.
    const name = String(job.name ?? id);
    const matrix = job.strategy?.matrix;
    if (matrix === undefined) {
      if (name.includes('${{')) {
        throw new Error(`job \`${id}\`: cannot resolve the expression in "${name}"`);
      }
      names.push(name);
      continue;
    }
    const combos = combosOf(id, matrix);
    if (combos.length === 0) {
      throw new Error(`job \`${id}\`: matrix expands to no legs`);
    }
    for (const combo of combos) {
      if (!name.includes('${{')) {
        // A matrix job whose name does not use the matrix gets the values
        // appended by GitHub: `name (a, b)`.
        names.push(`${name} (${Object.values(combo).join(', ')})`);
        continue;
      }
      const leg = name.replace(/\$\{\{\s*matrix\.([A-Za-z0-9_-]+)\s*\}\}/g, (whole, key) => {
        if (!(key in combo)) {
          throw new Error(`job \`${id}\`: "${name}" uses matrix.${key}, absent from a leg`);
        }
        return String(combo[key]);
      });
      if (leg.includes('${{')) {
        throw new Error(`job \`${id}\`: cannot resolve the expression in "${name}"`);
      }
      names.push(leg);
    }
  }
  return names;
}

/** `{ problems, required }`; no problems means the list and the CI agree. */
function compare(imageYml, ciYml) {
  const { required, gated } = gateOf(yaml.load(imageYml));
  const defined = ciJobNamesOf(yaml.load(ciYml)).filter((n) => gated.test(n));
  const problems = [];
  if (required.length === 0) {
    problems.push('REQUIRED_JOBS is empty');
  }
  const dupes = required.filter((n, i) => required.indexOf(n) !== i);
  if (dupes.length) {
    problems.push(`REQUIRED_JOBS lists more than once: ${dupes.join(', ')}`);
  }
  for (const n of required) {
    if (!gated.test(n)) {
      problems.push(`REQUIRED_JOBS names "${n}", which GATED_PATTERN does not match`);
    } else if (!defined.includes(n)) {
      problems.push(`REQUIRED_JOBS names "${n}", which labschat-ci.yml does not define`);
    }
  }
  for (const n of defined.filter((n) => !required.includes(n))) {
    problems.push(`labschat-ci.yml defines "${n}", missing from REQUIRED_JOBS`);
  }
  return { problems, required };
}

// Proof the comparison is not vacuous: a checker that always says "agree"
// would pass in CI forever. Each case must produce exactly the expected count.
// The fixture uses both matrix styles and trailing comments on purpose.
const FIXTURE_CI = `jobs:
  build:  # note
    name: Build (client)  # note
  flow:
    name: 'Tests (pkg: \${{ matrix.label }})'
    strategy:
      matrix:
        include:
          - { label: a, dir: a }
  block:
    name: Tests (blk \${{ matrix.label }})
    strategy:
      matrix:
        include:
          - label: b
            dir: b
  lint:
    name: Lint
`;
const fixtureImage = (names, pattern = '^Tests |^Build ') =>
  yaml.dump({
    jobs: {
      gate: { steps: [{ env: { GATED_PATTERN: pattern, REQUIRED_JOBS: names.join('\n') } }] },
    },
  });
const AGREE = ['Build (client)', 'Tests (pkg: a)', 'Tests (blk b)'];
const SELF = [
  ['agree', AGREE, undefined, 0],
  ['block-style leg missing from list', ['Build (client)', 'Tests (pkg: a)'], undefined, 1],
  ['list names a job CI lacks', [...AGREE, 'Tests (x)'], undefined, 1],
  ['duplicate in list', [...AGREE, 'Tests (blk b)'], undefined, 1],
  ['pattern no longer matches Build', AGREE, '^Tests ', 1],
];
for (const [label, names, pattern, expected] of SELF) {
  const got = compare(fixtureImage(names, pattern), FIXTURE_CI).problems.length;
  if (got !== expected) {
    console.log(
      `::error::check-image-gate-jobs self-check "${label}": expected ${expected} problem(s), got ${got}`,
    );
    process.exit(2);
  }
}

let result;
try {
  result = compare(
    fs.readFileSync(path.join(WORKFLOWS_DIR, 'labschat-image.yml'), 'utf8'),
    fs.readFileSync(path.join(WORKFLOWS_DIR, 'labschat-ci.yml'), 'utf8'),
  );
} catch (err) {
  console.log(`::error::check-image-gate-jobs: ${err.message}`);
  process.exit(1);
}
if (result.problems.length) {
  console.log(`::error::labschat-image's REQUIRED_JOBS and labschat-ci.yml disagree:`);
  for (const p of result.problems) {
    console.log(`  - ${p}`);
  }
  console.log(
    'Update REQUIRED_JOBS in labschat-image.yml in the same commit that changes the jobs.',
  );
  process.exit(1);
}
console.log(
  `OK — labschat-image REQUIRED_JOBS matches labschat-ci.yml's ${result.required.length} gated job(s).`,
);
