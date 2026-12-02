#!/usr/bin/env node
/**
 * Proof for scripts/mongod-binary.cjs and its wiring (task #655).
 *
 * On 01/12/2026 the five aws-ci-N runners (one machine, one `runner` user, one
 * HOME) all restored the Actions cache into ~/.cache/mongodb-binaries. A
 * restore is `tar -xf`, which unlinks and rewrites the mongod file, and while
 * one runner's tar held the new file open for writing, another runner's suite
 * spawning that same path got `spawn ETXTBSY`. The first cases rebuild that:
 * a child process holds the binary open for writing, as tar does mid restore,
 * and a spawn of the path fails; the old HOME layout fails that race and the
 * per-runner one does not. The kernel cases prove nothing about the workflow,
 * so the wiring cases read action.yml and labschat-ci.yml and require the
 * steps, their order and the cache key the script depends on.
 * No network, no real mongod: copies of `true` stand in for the binary.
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
  CLAIM_STALE_MS,
  binaryDir,
  stageDir,
  claimDir,
  prepareRun,
  reconcile,
  ensureBinary,
  assertResolvedInside,
} = require('./mongod-binary.cjs');

const ROOT = path.join(__dirname, '..');
const ACTION = '.github/actions/labschat-ci-setup/action.yml';
const WORKFLOW = '.github/workflows/labschat-ci.yml';
const NAME = 'mongod-x64-ubuntu-8.2.6';
const ARCHIVE = 'mongodb-linux-x86_64-ubuntu2404-8.2.6.tgz';
const TRUE = ['/usr/bin/true', '/bin/true'].find((p) => fs.existsSync(p));
const SLEEP = ['/usr/bin/sleep', '/bin/sleep'].find((p) => fs.existsSync(p));

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mongod-binary-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A runnable stand-in; `variant` appends bytes, so two variants run alike and differ in content. */
function installFake(file, variant = '') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.copyFileSync(TRUE, file);
  if (variant) {
    fs.appendFileSync(file, variant);
  }
  fs.chmodSync(file, 0o755);
}

function truncated(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(fs.readFileSync(TRUE).subarray(0, 64)), { mode: 0o755 });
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

// --- wiring: the kernel cases above say nothing about the workflow ----------

function load(rel) {
  return yaml.load(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

const isRun = (step, command) =>
  typeof step.run === 'string' && step.run.split('\n').some((line) => line.trim() === command);
const isCache = (step, kind) => (step.uses ?? '').startsWith(`actions/cache/${kind}@`);
const MONGO_KEY =
  "mongodb-binaries-${{ runner.os }}-${{ hashFiles('package-lock.json') }}-${{ steps.mongod.outputs.archive }}";

/** Index of the one step matching `predicate`; fails when there is none or more than one. */
function only(steps, predicate, what) {
  const found = steps.flatMap((step, index) => (predicate(step) ? [index] : []));
  assert.equal(found.length, 1, `${what}: expected exactly one step, found ${found.length}`);
  return found[0];
}

// The restore in the action, and the lookup and save on main, must name the
// same literal path and key: actions/cache hashes the path string into the
// entry's version, so a different spelling is a different cache, and a
// runner-expanded one (`${{ runner.workspace }}`) would be one cache per
// runner. The path stays inside the workspace: @actions/glob refuses `.` and
// `..` segments on save ("Relative pathing '.' and '..' is not allowed").
test('STAGE_PATH is a plain relative path inside the workspace', () => {
  assert.ok(!path.isAbsolute(STAGE_PATH));
  assert.ok(STAGE_PATH.split('/').every((segment) => segment !== '.' && segment !== '..'));
  const { a, b } = twoRunners('/x');
  assert.equal(stageDir(a), '/x/home/runner/r1/_work/labschat/labschat/.ci-mongodb-binaries');
  assert.notEqual(stageDir(a), stageDir(b));
});

// Removing `ensure` would leave the suites on whatever getPath() finds, the
// shared ~/.cache copy included; skipping the restore when a binary exists
// would leave a planted binary in place. Both turn this case red.
test('the action runs prepare, then an unconditional restore, then ensure', () => {
  const { steps } = load(ACTION).runs;
  const gated = "inputs.cache-mongo == 'true'";
  const prepare = only(steps, (s) => isRun(s, 'node scripts/mongod-binary.cjs prepare'), 'prepare');
  const restore = only(
    steps,
    (s) => isCache(s, 'restore') && s.with?.path === STAGE_PATH,
    'restore',
  );
  const ensure = only(steps, (s) => isRun(s, 'node scripts/mongod-binary.cjs ensure'), 'ensure');
  assert.ok(
    prepare < restore && restore < ensure,
    `order prepare=${prepare} restore=${restore} ensure=${ensure}`,
  );
  assert.equal(steps[prepare].id, 'mongod');
  for (const index of [prepare, restore, ensure]) {
    assert.equal(steps[index].if, gated, `step "${steps[index].name}"`);
  }
  assert.equal(steps[restore].with.key, MONGO_KEY);
  const text = fs.readFileSync(path.join(ROOT, ACTION), 'utf8');
  assert.doesNotMatch(text, /^\s*path:\s*~\/\.cache\/mongodb-binaries/m);
});

test('main saves only the download ensure verified, under the same path and key', () => {
  const { steps } = load(WORKFLOW).jobs.setup;
  const onMain = "github.ref == 'refs/heads/main'";
  const missed = `${onMain} && steps.mongo-bin.outputs.cache-hit != 'true'`;
  const prepare = only(steps, (s) => isRun(s, 'node scripts/mongod-binary.cjs prepare'), 'prepare');
  const lookup = only(steps, (s) => isCache(s, 'restore') && s.with?.path === STAGE_PATH, 'lookup');
  const ensure = only(
    steps,
    (s) => isRun(s, 'node scripts/mongod-binary.cjs ensure --keep-stage'),
    'ensure',
  );
  const save = only(steps, (s) => isCache(s, 'save') && s.with?.path === STAGE_PATH, 'save');
  assert.ok(
    prepare < lookup && lookup < ensure && ensure < save,
    'order prepare < lookup < ensure < save',
  );
  assert.equal(steps[prepare].id, 'mongod');
  assert.equal(steps[prepare].if, onMain);
  assert.equal(steps[lookup].id, 'mongo-bin');
  assert.equal(steps[lookup].with['lookup-only'], true);
  assert.equal(steps[ensure].if, missed);
  assert.equal(steps[save].if, missed);
  assert.equal(steps[lookup].with.key, MONGO_KEY);
  assert.equal(steps[save].with.key, MONGO_KEY);
  assert.doesNotMatch(
    fs.readFileSync(path.join(ROOT, WORKFLOW), 'utf8'),
    /^\s*path:\s*~\/\.cache\/mongodb-binaries/m,
  );
});

test('every job that starts mongod runs the action with cache-mongo', () => {
  const { jobs } = load(WORKFLOW);
  for (const name of ['tenant-invasion', 'test-api', 'test-packages']) {
    const setup = jobs[name].steps.find((s) => s.uses === './.github/actions/labschat-ci-setup');
    assert.equal(setup?.with?.['cache-mongo'], 'true', name);
  }
});

// --- prepare -----------------------------------------------------------------

test('prepareRun exports MONGOMS_DOWNLOAD_DIR as the runner dir and outputs the archive', (t) => {
  const root = scratch(t);
  const { a } = twoRunners(root);
  const envFile = path.join(root, 'env');
  const outputFile = path.join(root, 'out');
  const { dir } = prepareRun({
    workspace: a,
    runnerName: 'aws-ci-1',
    archive: ARCHIVE,
    envFile,
    outputFile,
  });
  assert.equal(dir, binaryDir(a));
  assert.equal(fs.readFileSync(envFile, 'utf8'), `MONGOMS_DOWNLOAD_DIR=${binaryDir(a)}\n`);
  assert.equal(fs.readFileSync(outputFile, 'utf8'), `archive=${ARCHIVE}\n`);
});

// The claim catches two runners using one directory at once. A runner
// registered again under another name in the same folder is not that: once
// the old name has been idle longer than any job, the new one takes over.
test('claimDir refuses a runner that claimed the dir recently and names the fix', (t) => {
  const dir = path.join(scratch(t), '_mongodb-binaries');
  const now = Date.now();
  claimDir(dir, 'aws-ci-1', now);
  claimDir(dir, 'aws-ci-1', now);
  assert.equal(fs.readdirSync(dir).length, 0);
  assert.throws(
    () => claimDir(dir, 'aws-ci-2', now + 60_000),
    (error) =>
      error.message.includes('"aws-ci-1"') && error.message.includes(`rm -f '${dir}.runner'`),
  );
  assert.throws(() => claimDir(dir, '', now), /RUNNER_NAME/);
});

test('claimDir hands an idle claim to the new runner name', (t) => {
  const dir = path.join(scratch(t), '_mongodb-binaries');
  const claim = `${dir}.runner`;
  const then = Date.now() - CLAIM_STALE_MS - 60_000;
  claimDir(dir, 'aws-ci-1', then);
  fs.utimesSync(claim, then / 1000, then / 1000);
  claimDir(dir, 'aws-ci-9');
  assert.equal(fs.readFileSync(claim, 'utf8').trim(), 'aws-ci-9');
  assert.throws(() => claimDir(dir, 'aws-ci-1'), /claimed by runner "aws-ci-9"/);
});

test('claimDir refreshes its claim, so a busy runner never looks idle', (t) => {
  const dir = path.join(scratch(t), '_mongodb-binaries');
  const claim = `${dir}.runner`;
  const then = Date.now() - CLAIM_STALE_MS - 60_000;
  claimDir(dir, 'aws-ci-1');
  fs.utimesSync(claim, then / 1000, then / 1000);
  claimDir(dir, 'aws-ci-1');
  assert.throws(() => claimDir(dir, 'aws-ci-2'), /claimed by runner "aws-ci-1"/);
});

// --- reconcile: the per-runner binary against the trusted copy ---------------

test('reconcile leaves a binary equal to the trusted copy untouched', (t) => {
  const root = scratch(t);
  const live = path.join(root, '_mongodb-binaries', NAME);
  const trusted = path.join(root, STAGE_PATH, NAME);
  installFake(live);
  installFake(trusted);
  const before = fs.statSync(live);
  assert.equal(reconcile(live, trusted, { keep: false }), 'kept');
  const after = fs.statSync(live);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal(fs.existsSync(trusted), false);
});

// What a PR job could leave behind: an ELF that answers --version but is not
// the binary main verified. Before #655 every job's restore overwrote it.
test('reconcile replaces, by rename, a runnable binary that differs from the trusted copy', (t) => {
  const root = scratch(t);
  const live = path.join(root, '_mongodb-binaries', NAME);
  const trusted = path.join(root, STAGE_PATH, NAME);
  installFake(live, 'planted');
  installFake(trusted);
  const trustedIno = fs.statSync(trusted).ino;
  assert.equal(spawnCode(live), 'exit 0');
  assert.equal(reconcile(live, trusted, { keep: false }), 'replaced');
  assert.equal(fs.statSync(live).ino, trustedIno);
  assert.deepEqual(fs.readFileSync(live), fs.readFileSync(TRUE));
});

test('reconcile keeps the trusted copy in place when asked, for the save on main', (t) => {
  const root = scratch(t);
  const live = path.join(root, '_mongodb-binaries', NAME);
  const trusted = path.join(root, STAGE_PATH, NAME);
  installFake(trusted);
  assert.equal(reconcile(live, trusted, { keep: true }), 'replaced');
  assert.deepEqual(fs.readFileSync(trusted), fs.readFileSync(live));
  assert.notEqual(fs.statSync(trusted).ino, fs.statSync(live).ino);
});

// Installing never rewrites an executable in place. Writing into a file a
// process is running fails with ETXTBSY (the copy below); rename(2) swaps the
// directory entry, the running process keeps its inode, and the next spawn
// gets the new file.
test('reconcile replaces the binary by rename while the old one is running', async (t) => {
  const root = scratch(t);
  const live = path.join(root, '_mongodb-binaries', NAME);
  fs.mkdirSync(path.dirname(live), { recursive: true });
  fs.copyFileSync(SLEEP, live);
  const running = spawn(live, ['30'], { stdio: 'ignore' });
  t.after(() => running.kill('SIGKILL'));
  await new Promise((resolve) => running.once('spawn', resolve));
  assert.throws(() => fs.copyFileSync(TRUE, live), { code: 'ETXTBSY' });
  const trusted = path.join(root, STAGE_PATH, NAME);
  installFake(trusted);
  assert.equal(reconcile(live, trusted, { keep: false }), 'replaced');
  assert.equal(spawnCode(live), 'exit 0');
  assert.equal(running.exitCode, null);
});

// A file that is not a whole ELF is never executed: on ENOEXEC execvp hands
// the file to /bin/sh, which would run its bytes as shell commands.
test('a trusted copy that is not a whole ELF is refused without being executed', (t) => {
  const root = scratch(t);
  const marker = path.join(root, 'executed');
  const live = path.join(root, '_mongodb-binaries', NAME);
  const trusted = path.join(root, STAGE_PATH, NAME);
  fs.mkdirSync(path.dirname(trusted), { recursive: true });
  fs.writeFileSync(trusted, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
  assert.throws(() => reconcile(live, trusted, { keep: false }), /does not run/);
  truncated(trusted);
  assert.throws(() => reconcile(live, trusted, { keep: false }), /does not run/);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(fs.existsSync(live), false);
});

// --- ensure ------------------------------------------------------------------

function ensureFixture(t) {
  const root = scratch(t);
  const dir = path.join(root, '_mongodb-binaries');
  const stage = path.join(root, STAGE_PATH);
  const downloads = [];
  const download = async (target) => {
    downloads.push(target);
    installFake(path.join(target, NAME));
  };
  const resolveTo = (file) => async () => file;
  return { root, dir, stage, downloads, download, resolveTo, live: path.join(dir, NAME) };
}

test('ensure reconciles against the restored copy without downloading', async (t) => {
  const f = ensureFixture(t);
  installFake(path.join(f.stage, NAME));
  installFake(f.live, 'planted');
  const result = await ensureBinary({
    ...f,
    name: NAME,
    resolve: f.resolveTo(f.live),
    keepStage: false,
  });
  assert.deepEqual(result, { file: f.live, source: 'restored', outcome: 'replaced' });
  assert.deepEqual(f.downloads, []);
  assert.equal(fs.existsSync(f.stage), false);
});

test('ensure downloads a trusted copy when the cache had none, even with a binary in place', async (t) => {
  const f = ensureFixture(t);
  installFake(f.live, 'planted');
  const result = await ensureBinary({
    ...f,
    name: NAME,
    resolve: f.resolveTo(f.live),
    keepStage: true,
  });
  assert.deepEqual(result, { file: f.live, source: 'downloaded', outcome: 'replaced' });
  assert.deepEqual(f.downloads, [f.stage]);
  assert.deepEqual(fs.readFileSync(path.join(f.stage, NAME)), fs.readFileSync(f.live));
});

test('ensure drops a broken restored copy and downloads instead', async (t) => {
  const f = ensureFixture(t);
  truncated(path.join(f.stage, NAME));
  const result = await ensureBinary({
    ...f,
    name: NAME,
    resolve: f.resolveTo(f.live),
    keepStage: false,
  });
  assert.equal(result.source, 'downloaded');
});

test('ensure refuses when mongodb-memory-server resolves a file outside the runner dir', async (t) => {
  const f = ensureFixture(t);
  installFake(path.join(f.stage, NAME));
  const shared = path.join(f.root, 'home', '.cache', 'mongodb-binaries', NAME);
  await assert.rejects(
    ensureBinary({ ...f, name: NAME, resolve: f.resolveTo(shared), keepStage: false }),
    /resolved .*\.cache\/mongodb-binaries.*expected .*_mongodb-binaries/s,
  );
});

test('assertResolvedInside accepts the per-runner file and rejects any other', () => {
  const file = '/w/r1/_work/_mongodb-binaries/' + NAME;
  assert.doesNotThrow(() => assertResolvedInside(file, file));
  assert.throws(
    () => assertResolvedInside('/home/runner/.cache/mongodb-binaries/' + NAME, file),
    /expected/,
  );
});
