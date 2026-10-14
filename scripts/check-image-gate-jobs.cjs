#!/usr/bin/env node
// labschat guard: the release gate in labschat-image.yml requires a fixed list
// of labschat-ci jobs by exact name (REQUIRED_JOBS). That list and the jobs
// labschat-ci.yml actually defines must agree, or the gate either refuses
// every tag (a job was renamed) or stops requiring a suite (a job was added
// and never listed). This compares the two on every PR, in the same commit
// that changes either side. Pure node (fs only) — workflow-guard runs before
// any `npm ci`.
//
// Line-based on purpose, like check-neutered-workflows.js: it reads the two
// shapes these files use and refuses anything it cannot resolve (a job name
// with an expression other than `${{ matrix.label }}`, a matrix with no
// labels, a missing or duplicated list) rather than guessing.

const fs = require('fs');
const path = require('path');

const WORKFLOWS_DIR = path.resolve(__dirname, '..', '.github', 'workflows');
const GATED = /^(Tests|Build) /;

const indentOf = (line) => line.length - line.trimStart().length;
const unquote = (s) => s.trim().replace(/^(['"])(.*)\1$/, '$2');

/** The REQUIRED_JOBS block scalar of labschat-image.yml, one name per line. */
function requiredJobsOf(imageYml) {
  const lines = imageYml.split('\n');
  const starts = lines
    .map((l, i) => (/^\s*REQUIRED_JOBS:\s*\|\s*$/.test(l) ? i : -1))
    .filter((i) => i !== -1);
  if (starts.length !== 1) {
    throw new Error(`expected exactly one \`REQUIRED_JOBS: |\` block, found ${starts.length}`);
  }
  const base = indentOf(lines[starts[0]]);
  const names = [];
  for (const line of lines.slice(starts[0] + 1)) {
    if (line.trim() === '') {
      continue;
    }
    if (indentOf(line) <= base) {
      break;
    }
    names.push(line.trim());
  }
  return names;
}

/** Every job name labschat-ci.yml produces, matrix legs expanded. */
function ciJobNamesOf(ciYml) {
  const lines = ciYml.split('\n');
  const start = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (start === -1) {
    throw new Error('no top-level `jobs:` in labschat-ci.yml');
  }
  const jobs = [];
  for (const line of lines.slice(start + 1)) {
    if (line.length > 0 && !/^[\s#]/.test(line)) {
      break;
    }
    const id = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (id) {
      jobs.push({ id: id[1], name: null, labels: [] });
      continue;
    }
    const job = jobs[jobs.length - 1];
    if (!job) {
      continue;
    }
    const name = /^ {4}name:\s*(.+)$/.exec(line);
    if (name) {
      job.name = unquote(name[1]);
    }
    const label = /^\s*-\s*\{\s*label:\s*([^,}]+)/.exec(line);
    if (label) {
      job.labels.push(unquote(label[1]));
    }
  }
  const names = [];
  for (const job of jobs) {
    // GitHub names an unnamed job by its id.
    const name = job.name ?? job.id;
    if (!name.includes('${{')) {
      names.push(name);
      continue;
    }
    const parts = name.split(/\$\{\{\s*matrix\.label\s*\}\}/);
    if (parts.some((p) => p.includes('${{'))) {
      throw new Error(`job \`${job.id}\`: cannot resolve the expression in "${name}"`);
    }
    if (job.labels.length === 0) {
      throw new Error(
        `job \`${job.id}\`: name uses matrix.label but no \`- { label: … }\` legs found`,
      );
    }
    names.push(...job.labels.map((l) => parts.join(l)));
  }
  return names;
}

/** Problems between the list and the CI file; empty means they agree. */
function compare(imageYml, ciYml) {
  const required = requiredJobsOf(imageYml);
  const gated = ciJobNamesOf(ciYml).filter((n) => GATED.test(n));
  const problems = [];
  const dupes = required.filter((n, i) => required.indexOf(n) !== i);
  if (dupes.length) {
    problems.push(`REQUIRED_JOBS lists more than once: ${dupes.join(', ')}`);
  }
  for (const n of required.filter((n) => !gated.includes(n))) {
    problems.push(
      `REQUIRED_JOBS names "${n}", which labschat-ci.yml does not define as a Tests/Build job`,
    );
  }
  for (const n of gated.filter((n) => !required.includes(n))) {
    problems.push(`labschat-ci.yml defines "${n}", missing from REQUIRED_JOBS`);
  }
  return problems;
}

// Proof the comparison is not vacuous: a checker that always says "agree"
// would pass in CI forever. Each case must produce exactly the expected count.
const FIXTURE_CI = `jobs:
  build:
    name: Build (client)
  test-packages:
    name: 'Tests (pkg: \${{ matrix.label }})'
    strategy:
      matrix:
        include:
          - { label: a, dir: a }
          - { label: b, dir: b }
  lint:
    name: Lint
`;
const fixtureImage = (names) =>
  `    env:\n      REQUIRED_JOBS: |\n${names.map((n) => `        ${n}\n`).join('')}    run: |\n`;
const SELF = [
  ['agree', ['Build (client)', 'Tests (pkg: a)', 'Tests (pkg: b)'], 0],
  ['leg missing from list', ['Build (client)', 'Tests (pkg: a)'], 1],
  [
    'list names a job CI lacks',
    ['Build (client)', 'Tests (pkg: a)', 'Tests (pkg: b)', 'Tests (x)'],
    1,
  ],
  [
    'duplicate in list',
    ['Build (client)', 'Tests (pkg: a)', 'Tests (pkg: b)', 'Tests (pkg: b)'],
    1,
  ],
];
for (const [label, names, expected] of SELF) {
  const got = compare(fixtureImage(names), FIXTURE_CI).length;
  if (got !== expected) {
    console.log(
      `::error::check-image-gate-jobs self-check "${label}": expected ${expected} problem(s), got ${got}`,
    );
    process.exit(2);
  }
}

let problems;
try {
  problems = compare(
    fs.readFileSync(path.join(WORKFLOWS_DIR, 'labschat-image.yml'), 'utf8'),
    fs.readFileSync(path.join(WORKFLOWS_DIR, 'labschat-ci.yml'), 'utf8'),
  );
} catch (err) {
  console.log(`::error::check-image-gate-jobs: ${err.message}`);
  process.exit(1);
}
if (problems.length) {
  console.log(`::error::labschat-image's REQUIRED_JOBS and labschat-ci.yml disagree:`);
  for (const p of problems) {
    console.log(`  - ${p}`);
  }
  console.log(
    'Update REQUIRED_JOBS in labschat-image.yml in the same commit that changes the jobs.',
  );
  process.exit(1);
}
const n = requiredJobsOf(
  fs.readFileSync(path.join(WORKFLOWS_DIR, 'labschat-image.yml'), 'utf8'),
).length;
console.log(`OK — labschat-image REQUIRED_JOBS matches labschat-ci.yml's ${n} Tests/Build job(s).`);
