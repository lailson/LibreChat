#!/usr/bin/env node
/**
 * One mongod binary per CI runner, never rewritten in place, and checked
 * every job against a copy main verified (task #655).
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
 * ~/.cache. Every job brings a trusted copy into STAGE_PATH, inside its own
 * workspace: the Actions cache entry, which only main writes, or on a miss a
 * fresh download whose archive matches the `.md5` fastdl.mongodb.org
 * publishes next to it (that `.md5` covers the `.tgz`, not the extracted
 * binary, so the binary is compared with the verified copy, not with the
 * `.md5`). A per-runner binary equal to the trusted copy is left untouched;
 * one that differs, a file a PR job planted included, is replaced with
 * rename(2), which swaps the directory entry without opening any executable
 * for writing. Main saves the fresh verified download, never the runner's file.
 *
 *   node scripts/mongod-binary.cjs prepare               claim the dir, export
 *                                                        MONGOMS_DOWNLOAD_DIR, output `archive`
 *   node scripts/mongod-binary.cjs ensure [--keep-stage] reconcile with the trusted copy, then
 *                                                        prove the library resolves the dir's file
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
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
/**
 * A claim idle this long belongs to a runner that is gone (registered again
 * under another name in the same folder), so a new name takes it over. Far
 * above the longest job (30 min), so two live runners sharing one directory,
 * the race of #655, still meet the refusal.
 */
const CLAIM_STALE_MS = 2 * 60 * 60 * 1000;
/** Ceiling for `mongod --version`; it answers in well under a second. */
const VERSION_TIMEOUT_MS = 30000;
const HASH_CHUNK_BYTES = 1 << 20;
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
 * Records which runner owns `dir`, refreshing the claim's mtime on every use,
 * and refuses another runner while the claim is fresh. The claim is a sibling
 * file, outside the cached directory, so a restored entry cannot carry it.
 * @param {string} dir
 * @param {string} runnerName
 * @param {number} [now]
 */
function claimDir(dir, runnerName, now = Date.now()) {
  if (!runnerName) {
    throw new Error('RUNNER_NAME is empty: cannot tell which runner owns the mongod directory');
  }
  fs.mkdirSync(dir, { recursive: true });
  const claim = `${dir}.runner`;
  let owner;
  let idleMs = 0;
  try {
    owner = fs.readFileSync(claim, 'utf8').trim();
    idleMs = now - fs.statSync(claim).mtimeMs;
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
  if (owner && owner !== runnerName && idleMs < CLAIM_STALE_MS) {
    throw new Error(
      `${dir} is claimed by runner "${owner}" (used ${Math.round(idleMs / 60000)} min ago) and ` +
        `runner "${runnerName}" resolved it too: two runners sharing the mongod binary is the ` +
        'ETXTBSY race of task #655. If two runners share this work folder, give each its own. ' +
        `If "${owner}" was only registered again as "${runnerName}", the claim passes over by ` +
        `itself after ${CLAIM_STALE_MS / 3600000} h idle, or now with: rm -f '${claim}'`,
    );
  }
  if (owner && owner !== runnerName) {
    console.log(`claim of ${dir} passes from idle runner "${owner}" to "${runnerName}"`);
  }
  fs.writeFileSync(claim, `${runnerName}\n`);
  const seconds = now / 1000;
  fs.utimesSync(claim, seconds, seconds);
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

/** sha256 of `file`, or null when it does not exist. MD5 is not enough to tell a planted file apart. */
function digest(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  try {
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.alloc(HASH_CHUNK_BYTES);
    let read;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, read));
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Makes `live` equal to `trusted`. Equal content is left untouched (same inode,
 * same mtime). Different or missing content is replaced with rename(2): a
 * process running the old file keeps its inode, and nothing is opened for
 * writing at `live`. With `keep`, `trusted` stays where it is (main saves it)
 * and a copy goes through a partial file in the target dir instead.
 * @param {string} live
 * @param {string} trusted
 * @param {{ keep: boolean }} options
 * @returns {'kept' | 'replaced'}
 */
function reconcile(live, trusted, { keep }) {
  if (!runs(trusted)) {
    throw new Error(`the trusted copy ${trusted} does not run`);
  }
  const expected = digest(trusted);
  if (digest(live) === expected) {
    if (!keep) {
      fs.rmSync(trusted, { force: true });
    }
    return 'kept';
  }
  fs.mkdirSync(path.dirname(live), { recursive: true });
  if (keep) {
    const partial = `${live}.partial-${process.pid}`;
    fs.copyFileSync(trusted, partial);
    fs.chmodSync(partial, 0o755);
    fs.renameSync(partial, live);
  } else {
    fs.renameSync(trusted, live);
  }
  if (digest(live) !== expected) {
    throw new Error(`${live} does not match the trusted copy after the install`);
  }
  return 'replaced';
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

/**
 * @param {{ workspace: string; runnerName: string; archive: string; envFile: string; outputFile: string }} input
 */
function prepareRun({ workspace, runnerName, archive, envFile, outputFile }) {
  const dir = binaryDir(workspace);
  claimDir(dir, runnerName);
  fs.appendFileSync(envFile, `MONGOMS_DOWNLOAD_DIR=${dir}\n`);
  fs.appendFileSync(outputFile, `archive=${archive}\n`);
  return { dir };
}

/**
 * Brings the trusted copy into `stage` (the restored cache entry, or a fresh
 * MD5-checked download when there is none or it does not run), reconciles the
 * per-runner binary with it, and proves mongodb-memory-server resolves that
 * binary.
 * @param {{
 *   dir: string; stage: string; name: string; keepStage: boolean;
 *   download: (target: string) => Promise<void>; resolve: () => Promise<string>;
 * }} input
 */
async function ensureBinary({ dir, stage, name, keepStage, download, resolve }) {
  const live = path.join(dir, name);
  const trusted = path.join(stage, name);
  let source = 'restored';
  if (!runs(trusted)) {
    fs.rmSync(stage, { recursive: true, force: true });
    await download(stage);
    source = 'downloaded';
  }
  const outcome = reconcile(live, trusted, { keep: keepStage });
  if (!keepStage) {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  assertResolvedInside(await resolve(), live);
  return { file: live, source, outcome };
}

/** Names of the default mongod for this machine: the binary file and the archive it comes from. */
async function mongodNames() {
  const { DryMongoBinary } = require('mongodb-memory-server-core');
  const {
    MongoBinaryDownloadUrl,
  } = require('mongodb-memory-server-core/lib/util/MongoBinaryDownloadUrl');
  const options = await DryMongoBinary.generateOptions();
  const name = await DryMongoBinary.getBinaryName(options);
  const archive = await new MongoBinaryDownloadUrl(options).getArchiveName();
  return { options, name, archive };
}

function required(variable) {
  const value = process.env[variable];
  if (!value) {
    throw new Error(`${variable} is not set: run this from a GitHub Actions step`);
  }
  return value;
}

async function prepare() {
  const { archive } = await mongodNames();
  const { dir } = prepareRun({
    workspace: required('GITHUB_WORKSPACE'),
    runnerName: process.env.RUNNER_NAME ?? '',
    archive,
    envFile: required('GITHUB_ENV'),
    outputFile: required('GITHUB_OUTPUT'),
  });
  console.log(`mongod dir ${dir}, archive ${archive}`);
}

async function ensure(args) {
  const dir = required('MONGOMS_DOWNLOAD_DIR');
  if (!path.isAbsolute(dir)) {
    throw new Error('MONGOMS_DOWNLOAD_DIR must be an absolute path (set by `prepare`)');
  }
  const { DryMongoBinary, MongoBinary } = require('mongodb-memory-server-core');
  const { options, name } = await mongodNames();
  const result = await ensureBinary({
    dir,
    stage: stageDir(required('GITHUB_WORKSPACE')),
    name,
    keepStage: args.includes('--keep-stage'),
    // Into the stage, never the dir: the download writes its file in place.
    download: async (target) => {
      await MongoBinary.download({ ...options, downloadDir: target, checkMD5: true });
    },
    resolve: async () => {
      DryMongoBinary.binaryCache.clear();
      process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
      return MongoBinary.getPath();
    },
  });
  console.log(
    `mongod ${result.outcome} from the ${result.source} copy; suites resolve ${result.file}`,
  );
}

module.exports = {
  STAGE_PATH,
  CLAIM_STALE_MS,
  binaryDir,
  stageDir,
  claimDir,
  prepareRun,
  reconcile,
  ensureBinary,
  assertResolvedInside,
};

if (require.main === module) {
  const commands = { prepare, ensure };
  const command = commands[process.argv[2]];
  if (!command) {
    console.error('usage: node scripts/mongod-binary.cjs prepare|ensure [--keep-stage]');
    process.exit(2);
  }
  command(process.argv.slice(3)).catch((error) => {
    console.error(`::error::${error.message}`);
    process.exit(1);
  });
}
