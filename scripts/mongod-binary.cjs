#!/usr/bin/env node
/**
 * One mongod binary per CI runner, written once and never rewritten under a
 * running suite (task #655).
 *
 * Measured on 01/12/2026: the five aws-ci-N runners are one machine
 * (ip-172-31-5-207) and one user, with work dirs /home/runner/rN/_work and a
 * single HOME, /home/runner. Every backend job restored the Actions cache
 * into ~/.cache/mongodb-binaries, and a restore is `tar -xf`: it unlinks the
 * mongod file and writes a new one. A suite on another runner that spawned
 * mongod while that tar held the file open got `spawn ETXTBSY`. All six
 * ETXTBSY failures of that day printed within 0.2 s of the end of a mongod
 * restore by a sibling job on another aws-ci runner; the runners on other
 * machines had none.
 *
 * The binary now lives in the runner's own `_work` (binaryDir), which
 * mongodb-memory-server finds through MONGOMS_DOWNLOAD_DIR before it looks at
 * ~/.cache. A binary already there that runs is never touched. A missing one
 * arrives in STAGE_PATH, inside this runner's workspace (from the Actions
 * cache, or a download), and is moved into place with rename(2), which swaps
 * the directory entry without opening any executable for writing.
 *
 *   node scripts/mongod-binary.cjs prepare   claim the dir, drop a broken binary,
 *                                            export MONGOMS_DOWNLOAD_DIR, output `present`
 *   node scripts/mongod-binary.cjs ensure    install from STAGE_PATH or download when
 *                                            missing, then prove the library resolves it
 *   node scripts/mongod-binary.cjs stage     copy the binary into STAGE_PATH (main's save)
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

/**
 * The actions/cache `path`, relative to GITHUB_WORKSPACE. Literal on purpose:
 * actions/cache hashes the path string into the entry's version, so this one
 * spelling lets an entry saved on one runner restore on every other, and the
 * relative path lands it in the restoring runner's own workspace. It cannot
 * reach `_work` directly: @actions/glob refuses `..` segments when saving.
 */
const STAGE_PATH = '.ci-mongodb-binaries';
/** The runner's `_work`, seen from GITHUB_WORKSPACE (`<runner>/_work/<repo>/<repo>`). */
const RUNNER_WORK = '../..';
/** Ceiling for `mongod --version`; it answers in well under a second. */
const VERSION_TIMEOUT_MS = 30000;
const ELF_MAGIC = 0x7f454c46;
const ELFCLASS64 = 2;
const ELFDATA2LSB = 1;
const ELF64_HEADER_SIZE = 64;
const ELF64_PHDR_SIZE = 56;

/** @param {string} workspace GITHUB_WORKSPACE */
function binaryDir(workspace) {
  return path.resolve(workspace, RUNNER_WORK, '_mongodb-binaries');
}

/** @param {string} workspace GITHUB_WORKSPACE */
function stageDir(workspace) {
  return path.resolve(workspace, STAGE_PATH);
}

/**
 * Records which runner owns `dir` and refuses any other one. The claim is a
 * sibling file, outside the cached directory, so a restored entry cannot bring
 * the name of the runner that saved it.
 * @param {string} dir
 * @param {string} runnerName
 */
function claimDir(dir, runnerName) {
  if (!runnerName) {
    throw new Error('RUNNER_NAME is empty: cannot tell which runner owns the mongod directory');
  }
  fs.mkdirSync(dir, { recursive: true });
  const claim = `${dir}.runner`;
  try {
    fs.writeFileSync(claim, `${runnerName}\n`, { flag: 'wx' });
    return;
  } catch (error) {
    if (error.code !== 'EEXIST') {
      throw error;
    }
  }
  const owner = fs.readFileSync(claim, 'utf8').trim();
  if (owner !== runnerName) {
    throw new Error(
      `${dir} is claimed by runner "${owner}" and runner "${runnerName}" resolved it too: ` +
        'two runners sharing the mongod binary is the ETXTBSY race of task #655. ' +
        `Give each runner its own work folder; delete ${claim} only after a runner was renamed.`,
    );
  }
}

/**
 * True when `file` is a 64-bit little-endian ELF (every runner here is
 * x64 or arm64 Linux) whose program headers, segments and section table all
 * fit inside it. A truncated file must be caught here, before any spawn: the
 * kernel answers ENOEXEC and execvp then hands the file to /bin/sh, which runs
 * its bytes as shell commands.
 * @param {string} file
 */
function wholeElf(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
  try {
    const size = BigInt(fs.fstatSync(fd).size);
    const read = (position, length) => {
      const buffer = Buffer.alloc(length);
      return fs.readSync(fd, buffer, 0, length, position) === length ? buffer : null;
    };
    const header = read(0, ELF64_HEADER_SIZE);
    if (
      !header ||
      header.readUInt32BE(0) !== ELF_MAGIC ||
      header[4] !== ELFCLASS64 ||
      header[5] !== ELFDATA2LSB
    ) {
      return false;
    }
    const phoff = header.readBigUInt64LE(0x20);
    const shoff = header.readBigUInt64LE(0x28);
    const phentsize = header.readUInt16LE(0x36);
    const phnum = header.readUInt16LE(0x38);
    const shentsize = BigInt(header.readUInt16LE(0x3a));
    const shnum = BigInt(header.readUInt16LE(0x3c));
    const tableEnd = phoff + BigInt(phentsize * phnum);
    if (phentsize < ELF64_PHDR_SIZE || tableEnd > size || shoff + shentsize * shnum > size) {
      return false;
    }
    const table = read(Number(phoff), phentsize * phnum);
    for (let i = 0; table && i < phnum; i++) {
      const offset = table.readBigUInt64LE(i * phentsize + 0x08);
      const filesz = table.readBigUInt64LE(i * phentsize + 0x20);
      if (offset + filesz > size) {
        return false;
      }
    }
    return table !== null;
  } finally {
    fs.closeSync(fd);
  }
}

/** @param {string} file */
function runs(file) {
  if (!wholeElf(file)) {
    return false;
  }
  const result = spawnSync(file, ['--version'], { stdio: 'ignore', timeout: VERSION_TIMEOUT_MS });
  return !result.error && result.status === 0;
}

/**
 * Claims `dir` and reports whether `binaryName` in it runs. A file that does
 * not run (a restore or download killed halfway) is removed so the restore
 * writes a whole one; a file that runs is left untouched.
 * @param {string} dir
 * @param {string} binaryName
 * @param {string} runnerName
 */
function prepareDir(dir, binaryName, runnerName) {
  claimDir(dir, runnerName);
  const file = path.join(dir, binaryName);
  if (runs(file)) {
    return { file, present: true };
  }
  fs.rmSync(file, { force: true });
  return { file, present: false };
}

/**
 * Moves a staged binary to `file` when it runs, with rename(2): a process
 * running the old `file` keeps its inode and nothing is opened for writing
 * at `file`. A staged file that does not run is removed. Returns whether it
 * installed.
 * @param {string} staged
 * @param {string} file
 */
function installStaged(staged, file) {
  if (!runs(staged)) {
    fs.rmSync(staged, { force: true });
    return false;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.renameSync(staged, file);
  } catch (error) {
    if (error.code !== 'EXDEV') {
      throw error;
    }
    const partial = `${file}.partial-${process.pid}`;
    fs.copyFileSync(staged, partial);
    fs.chmodSync(partial, 0o755);
    fs.renameSync(partial, file);
    fs.rmSync(staged, { force: true });
  }
  return true;
}

/**
 * @param {string} resolved what mongodb-memory-server resolved
 * @param {string} expected the per-runner file
 */
function assertResolvedInside(resolved, expected) {
  if (path.resolve(resolved) !== path.resolve(expected)) {
    throw new Error(
      `mongodb-memory-server resolved ${resolved}, expected ${expected}: ` +
        'the suites would spawn a binary other runners may be rewriting',
    );
  }
}

/** The file name mongodb-memory-server gives the binary of its default version on this machine. */
async function binaryName() {
  const { DryMongoBinary } = require('mongodb-memory-server-core');
  const options = await DryMongoBinary.generateOptions();
  return DryMongoBinary.getBinaryName(options);
}

function appendTo(variable, line) {
  const file = process.env[variable];
  if (!file) {
    throw new Error(`${variable} is not set: run this from a GitHub Actions step`);
  }
  fs.appendFileSync(file, `${line}\n`);
}

async function prepare() {
  const dir = binaryDir(workspace());
  const { file, present } = prepareDir(dir, await binaryName(), process.env.RUNNER_NAME ?? '');
  appendTo('GITHUB_ENV', `MONGOMS_DOWNLOAD_DIR=${dir}`);
  appendTo('GITHUB_OUTPUT', `present=${present}`);
  console.log(present ? `mongod present, kept as is: ${file}` : `mongod absent: ${file}`);
}

function downloadDirFromEnv() {
  const dir = process.env.MONGOMS_DOWNLOAD_DIR;
  if (!dir || !path.isAbsolute(dir)) {
    throw new Error('MONGOMS_DOWNLOAD_DIR must be an absolute path (set by `prepare`)');
  }
  return dir;
}

function workspace() {
  return process.env.GITHUB_WORKSPACE || process.cwd();
}

async function ensure() {
  const dir = downloadDirFromEnv();
  const { DryMongoBinary, MongoBinary } = require('mongodb-memory-server-core');
  const name = await binaryName();
  const file = path.join(dir, name);
  const stage = stageDir(workspace());
  if (runs(file)) {
    console.log(`mongod present, kept as is: ${file}`);
  } else if (installStaged(path.join(stage, name), file)) {
    console.log(`mongod installed from the restored cache: ${file}`);
  } else {
    // Into the stage, not the dir: getPath() would settle for a copy in
    // ~/.cache, and the download writes its file in place.
    const options = await DryMongoBinary.generateOptions();
    await MongoBinary.download({ ...options, downloadDir: stage, checkMD5: true });
    if (!installStaged(path.join(stage, name), file)) {
      throw new Error(`the downloaded ${name} does not run`);
    }
    console.log(`mongod downloaded: ${file}`);
  }
  fs.rmSync(stage, { recursive: true, force: true });
  DryMongoBinary.binaryCache.clear();
  process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
  const resolved = await MongoBinary.getPath();
  assertResolvedInside(resolved, file);
  console.log(`suites resolve mongod to ${resolved}`);
}

/** Copies the per-runner binary into STAGE_PATH for main's actions/cache save. */
async function stage() {
  const name = await binaryName();
  const file = path.join(downloadDirFromEnv(), name);
  if (!runs(file)) {
    throw new Error(`${file} does not run: run \`ensure\` first`);
  }
  const target = stageDir(workspace());
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(file, path.join(target, name));
  console.log(`mongod staged for the cache save: ${path.join(target, name)}`);
}

module.exports = {
  STAGE_PATH,
  binaryDir,
  stageDir,
  claimDir,
  prepareDir,
  installStaged,
  assertResolvedInside,
};

if (require.main === module) {
  const commands = { prepare, ensure, stage };
  const command = commands[process.argv[2]];
  if (!command) {
    console.error('usage: node scripts/mongod-binary.cjs prepare|ensure|stage');
    process.exit(2);
  }
  command().catch((error) => {
    console.error(`::error::${error.message}`);
    process.exit(1);
  });
}
