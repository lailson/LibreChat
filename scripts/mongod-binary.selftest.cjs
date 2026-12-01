#!/usr/bin/env node
/**
 * Proof for scripts/mongod-binary.cjs (task #655).
 *
 * On 01/12/2026 the five aws-ci-N runners (one machine, one `runner` user, one
 * HOME) all restored the Actions cache into ~/.cache/mongodb-binaries. A
 * restore is `tar -xf`, which unlinks and rewrites the mongod file, and while
 * one runner's tar held the new file open for writing, another runner's suite
 * spawning that same path got `spawn ETXTBSY`. The first case below rebuilds
 * that: a child process holds the binary open for writing, as tar does mid
 * restore, and a spawn of the path fails. The second asserts that the layout
 * the workflow uses gives each runner its own file, and that the old
 * HOME-based layout fails the same check, so the test can tell the two apart.
 * No network, no real mongod: a copy of `true` stands in for the binary.
 *
 *   node --test scripts/mongod-binary.selftest.cjs
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('child_process');
const yaml = require('js-yaml');
const {
  STAGE_PATH,
  binaryDir,
  stageDir,
  claimDir,
  prepareDir,
  installStaged,
  assertResolvedInside,
} = require('./mongod-binary.cjs');

const ROOT = path.join(__dirname, '..');
const NAME = 'mongod-x64-ubuntu-8.2.6';
const TRUE = ['/usr/bin/true', '/bin/true'].find((p) => fs.existsSync(p));
const SLEEP = ['/usr/bin/sleep', '/bin/sleep'].find((p) => fs.existsSync(p));

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mongod-binary-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function installFake(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.copyFileSync(TRUE, file);
  fs.chmodSync(file, 0o755);
}

/** A second process opens `file` for writing and keeps it open, as tar does while it restores it. */
async function holdOpenForWrite(t, file) {
  const child = spawn(
    process.execPath,
    [
      '-e',
      "require('fs').openSync(process.argv[1], 'r+'); console.log('open'); setInterval(() => {}, 1e3);",
      file,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  t.after(() => child.kill('SIGKILL'));
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`writer exited early (${code})`)));
    child.stdout.once('data', resolve);
  });
}

function spawnCode(file) {
  const result = spawnSync(file, ['--version']);
  return result.error ? result.error.code : `exit ${result.status}`;
}

/** Two runners of one machine: same HOME, each with its own `_work`, as aws-ci-1..5 measured. */
function twoRunners(root) {
  const home = path.join(root, 'home', 'runner');
  return {
    home,
    a: path.join(home, 'r1', '_work', 'labschat', 'labschat'),
    b: path.join(home, 'r2', '_work', 'labschat', 'labschat'),
  };
}

/**
 * Runner B is mid-restore of the file its layout resolves; runner A spawns the
 * file its own layout resolves. Returns what A's spawn got.
 */
async function raceBetweenRunners(t, resolveDir) {
  const { home, a, b } = twoRunners(scratch(t));
  const fileA = path.join(resolveDir(a, home), NAME);
  const fileB = path.join(resolveDir(b, home), NAME);
  installFake(fileA);
  installFake(fileB);
  await holdOpenForWrite(t, fileB);
  return spawnCode(fileA);
}

test('a binary another process holds open for writing cannot be spawned (ETXTBSY)', async (t) => {
  const file = path.join(scratch(t), NAME);
  installFake(file);
  assert.equal(spawnCode(file), 'exit 0');
  await holdOpenForWrite(t, file);
  assert.equal(spawnCode(file), 'ETXTBSY');
});

test('the old layout (~/.cache/mongodb-binaries) is shared by the runners and fails the race', async (t) => {
  const legacy = (_workspace, home) => path.join(home, '.cache', 'mongodb-binaries');
  assert.equal(await raceBetweenRunners(t, legacy), 'ETXTBSY');
});

test('the workflow layout gives each runner its own binary, so the race does not reach it', async (t) => {
  assert.equal(await raceBetweenRunners(t, (workspace) => binaryDir(workspace)), 'exit 0');
  const { a, b } = twoRunners('/x');
  assert.equal(binaryDir(a), '/x/home/runner/r1/_work/_mongodb-binaries');
  assert.equal(binaryDir(b), '/x/home/runner/r2/_work/_mongodb-binaries');
});

/** Every actions/cache step that names the mongod binary, in the workflow and the composite action. */
function mongodCacheSteps() {
  const files = [
    '.github/workflows/labschat-ci.yml',
    '.github/actions/labschat-ci-setup/action.yml',
  ];
  return files.flatMap((rel) => {
    const doc = yaml.load(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    const steps = doc.runs
      ? doc.runs.steps
      : Object.values(doc.jobs).flatMap((job) => job.steps ?? []);
    return steps
      .filter((step) => /^actions\/cache(\/(restore|save))?@/.test(step.uses ?? ''))
      .filter((step) => /mongo/i.test(`${step.with?.path} ${step.with?.key}`))
      .map((step) => ({ rel, name: step.name, path: step.with.path }));
  });
}

// The restore in the composite action, and the lookup and save on main, must
// name the same literal path: actions/cache hashes the path string into the
// entry's version, so a different spelling is a different cache, and a
// runner-expanded one (`${{ runner.workspace }}`) would be one cache per runner.
// It stays inside the workspace: @actions/glob refuses `.` and `..` segments
// on save ("Relative pathing '.' and '..' is not allowed").
test('every mongod cache step uses STAGE_PATH, inside the workspace, and none uses the shared HOME', () => {
  const steps = mongodCacheSteps();
  assert.ok(steps.length >= 3, `expected restore, lookup and save, got ${JSON.stringify(steps)}`);
  for (const step of steps) {
    assert.equal(step.path, STAGE_PATH, `${step.rel}: "${step.name}"`);
  }
  assert.ok(!path.isAbsolute(STAGE_PATH));
  assert.ok(STAGE_PATH.split('/').every((segment) => segment !== '.' && segment !== '..'));
  const { a, b } = twoRunners('/x');
  assert.equal(stageDir(a), '/x/home/runner/r1/_work/labschat/labschat/.ci-mongodb-binaries');
  assert.notEqual(stageDir(a), stageDir(b));
  for (const rel of [
    '.github/workflows/labschat-ci.yml',
    '.github/actions/labschat-ci-setup/action.yml',
  ]) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(text, /^\s*path:\s*~\/\.cache\/mongodb-binaries/m, rel);
  }
});

// Installing never rewrites an executable in place. Writing into a file a
// process is running fails with ETXTBSY (the copy below); rename(2) swaps the
// directory entry, the running process keeps its inode, and the next spawn
// gets the new file.
test('installStaged replaces the binary by rename while the old one is running', async (t) => {
  const root = scratch(t);
  const file = path.join(root, '_mongodb-binaries', NAME);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.copyFileSync(SLEEP, file);
  const running = spawn(file, ['30'], { stdio: 'ignore' });
  t.after(() => running.kill('SIGKILL'));
  await new Promise((resolve) => running.once('spawn', resolve));
  assert.throws(() => fs.copyFileSync(TRUE, file), { code: 'ETXTBSY' });
  const staged = path.join(root, STAGE_PATH, NAME);
  installFake(staged);
  assert.equal(installStaged(staged, file), true);
  assert.equal(fs.existsSync(staged), false);
  assert.equal(spawnCode(file), 'exit 0');
  assert.equal(running.exitCode, null);
});

test('installStaged drops a staged file that does not run and leaves the dir alone', (t) => {
  const root = scratch(t);
  const file = path.join(root, '_mongodb-binaries', NAME);
  const staged = path.join(root, STAGE_PATH, NAME);
  fs.mkdirSync(path.dirname(staged), { recursive: true });
  fs.writeFileSync(staged, Buffer.from(fs.readFileSync(TRUE).subarray(0, 64)), { mode: 0o755 });
  assert.equal(installStaged(staged, file), false);
  assert.equal(fs.existsSync(staged), false);
  assert.equal(fs.existsSync(file), false);
});

test('prepareDir keeps a usable binary as it is, without rewriting it', (t) => {
  const dir = path.join(scratch(t), '_mongodb-binaries');
  const file = path.join(dir, NAME);
  installFake(file);
  const before = fs.statSync(file);
  assert.deepEqual(prepareDir(dir, NAME, 'aws-ci-1'), { file, present: true });
  const after = fs.statSync(file);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeMs, before.mtimeMs);
});

test('prepareDir removes a binary that does not run (a restore killed halfway) and reports it absent', (t) => {
  const dir = path.join(scratch(t), '_mongodb-binaries');
  const file = path.join(dir, NAME);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, Buffer.from(fs.readFileSync(TRUE).subarray(0, 64)), { mode: 0o755 });
  assert.deepEqual(prepareDir(dir, NAME, 'aws-ci-1'), { file, present: false });
  assert.equal(fs.existsSync(file), false);
});

// A file that is not a whole ELF is never executed: on ENOEXEC execvp hands
// the file to /bin/sh, which would run its bytes as shell commands.
test('prepareDir removes a non-ELF file without executing it', (t) => {
  const root = scratch(t);
  const dir = path.join(root, '_mongodb-binaries');
  const marker = path.join(root, 'executed');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, NAME), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
  assert.equal(prepareDir(dir, NAME, 'aws-ci-1').present, false);
  assert.equal(fs.existsSync(marker), false);
});

test('prepareDir reports an empty dir as absent', (t) => {
  const dir = path.join(scratch(t), '_mongodb-binaries');
  assert.deepEqual(prepareDir(dir, NAME, 'aws-ci-1'), {
    file: path.join(dir, NAME),
    present: false,
  });
});

// The step that fails when two runners resolve the same directory: the first
// claims it, any other name is refused. The claim lives beside the directory,
// not in it, so a restored cache entry saved by another runner cannot carry it.
test('claimDir refuses a directory another runner already claimed', (t) => {
  const dir = path.join(scratch(t), '_mongodb-binaries');
  claimDir(dir, 'aws-ci-1');
  claimDir(dir, 'aws-ci-1');
  assert.equal(fs.readdirSync(dir).length, 0);
  assert.throws(() => claimDir(dir, 'aws-ci-2'), /claimed by runner "aws-ci-1".*aws-ci-2/s);
  assert.throws(() => claimDir(dir, ''), /RUNNER_NAME/);
});

test('assertResolvedInside accepts the per-runner file and rejects any other', () => {
  const file = '/w/r1/_work/_mongodb-binaries/' + NAME;
  assert.doesNotThrow(() => assertResolvedInside(file, file));
  assert.throws(
    () => assertResolvedInside('/home/runner/.cache/mongodb-binaries/' + NAME, file),
    /resolved .*\.cache\/mongodb-binaries.*expected .*_mongodb-binaries/s,
  );
});
