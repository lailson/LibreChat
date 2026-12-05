import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { RetargetList, TrailRecord, TrailSink } from './types';
import { MIN_DIGEST_KEY_BYTES } from './fingerprint';
import { RetargetSafeError } from './types';
import { parseRetargetList } from './list';

/**
 * Read at call time, never at module load: `@librechat/api` re-exports this module, and suites
 * that mock `fs` without `constants` must still be able to import the package.
 */
function readFlags(): number {
  const { O_RDONLY, O_NOFOLLOW } = fs.constants;
  return O_RDONLY | O_NOFOLLOW;
}

function appendFlags(): number {
  const { O_WRONLY, O_APPEND, O_CREAT, O_NOFOLLOW } = fs.constants;
  return O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW;
}

function createFlags(): number {
  const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = fs.constants;
  return O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW;
}

/**
 * The real location `file` would be written to: its parent resolved through every symlink,
 * and the file itself refused when it is a symlink. A link outside a checkout pointing into
 * one (or a linked ancestor directory) therefore cannot smuggle a write past the guard.
 */
function isSymlink(file: string): boolean {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

function realTarget(file: string): string {
  const resolved = path.resolve(file);
  let parent: string;
  try {
    parent = fs.realpathSync(path.dirname(resolved));
  } catch {
    throw new RetargetSafeError(`refused: the directory of ${file} does not exist`);
  }
  const target = path.join(parent, path.basename(resolved));
  /** `lstat`, not `exists`: a dangling link must be refused too, not followed on create. */
  if (isSymlink(target)) {
    throw new RetargetSafeError(`refused: ${file} is a symbolic link`);
  }
  return target;
}

/**
 * The list, trail, key and session files name or unlock real agents of a real stack, so they
 * must never land in a repository. Walks up the resolved path looking for `.git` (a directory,
 * or a file in a worktree). Returns the resolved path to use from here on.
 */
export function assertOutsideRepository(file: string): string {
  const target = realTarget(file);
  let dir = path.dirname(target);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) {
      throw new RetargetSafeError(
        `refused: ${file} is inside a git working tree; keep it local and unversioned`,
      );
    }
    const parent = path.dirname(dir);
    if (parent === dir) return target;
    dir = parent;
  }
}

/**
 * Refuses anything but a regular file owned by the user running the tool and readable by that
 * user only: it holds a session or a key. Owner-only bits alone do not say whose file it is.
 */
export function assertOwnerOnly(file: string): void {
  const stat = fs.lstatSync(file);
  if (!stat.isFile()) {
    throw new RetargetSafeError(`refused: ${file} is not a regular file`);
  }
  const uid = process.getuid?.();
  if (uid != null && stat.uid !== uid) {
    throw new RetargetSafeError(`refused: ${file} is not owned by the user running this tool`);
  }
  if ((stat.mode & 0o077) !== 0) {
    throw new RetargetSafeError(`refused: ${file} is readable by other users; chmod 600 it`);
  }
}

/** A secret input (session state): outside any checkout, regular, owner-only. */
export function assertSecretFile(file: string): string {
  const target = assertOutsideRepository(file);
  if (!fs.existsSync(target)) {
    throw new RetargetSafeError(`refused: ${file} does not exist`);
  }
  assertOwnerOnly(target);
  return target;
}

function readNoFollow(file: string): Buffer {
  const fd = fs.openSync(file, readFlags());
  try {
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function loadRetargetList(file: string): RetargetList {
  const target = assertOutsideRepository(file);
  let raw: unknown;
  try {
    raw = JSON.parse(readNoFollow(target).toString('utf8'));
  } catch {
    /** The parser's message quotes the input; keep list content off the terminal. */
    throw new RetargetSafeError('invalid_list: not readable JSON');
  }
  const parsed = parseRetargetList(raw);
  if (!parsed.ok) {
    throw new RetargetSafeError(`${parsed.error.code}: ${parsed.error.message}`);
  }
  return parsed.value;
}

/**
 * Append-only JSON lines, created owner-only and opened without following a link; each
 * record is fsynced before the call returns, so an intent is durable before its write.
 * A record the file system took only in part (a full disk or quota returns a short count, not
 * an error) throws, so the write it announces is never sent; every later record is refused
 * too, since it would land after the fragment and leave a malformed line in the middle.
 */
export function openTrail(file: string): TrailSink {
  const target = assertOutsideRepository(file);
  const fd = fs.openSync(target, appendFlags(), 0o600);
  fs.fchmodSync(fd, 0o600);
  let broken = false;
  return (record: TrailRecord) => {
    if (broken) throw new RetargetSafeError('trail_write_failed: an earlier record was cut short');
    const line = Buffer.from(`${JSON.stringify(record)}\n`, 'utf8');
    let written: number;
    try {
      written = fs.writeSync(fd, line);
    } catch (error) {
      broken = true;
      throw error;
    }
    if (written !== line.length) {
      broken = true;
      throw new RetargetSafeError('trail_write_failed: short write; see the recovery steps');
    }
    fs.fsyncSync(fd);
  };
}

/**
 * The HMAC key for the trail's digests lives next to it (`<trail>.key`, 0600), created on the
 * first run. Sharing the trail alone then reveals nothing that can be confirmed by guessing.
 */
export function openDigestKey(trailFile: string): Buffer {
  const target = assertOutsideRepository(`${trailFile}.key`);
  if (!fs.existsSync(target)) {
    const trail = assertOutsideRepository(trailFile);
    if (fs.existsSync(trail) && fs.statSync(trail).size > 0) {
      throw new RetargetSafeError('digest_key_missing: restore the original key for this trail');
    }
    const fd = fs.openSync(target, createFlags(), 0o600);
    try {
      fs.writeSync(fd, randomBytes(MIN_DIGEST_KEY_BYTES));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }
  assertOwnerOnly(target);
  const key = readNoFollow(target);
  if (key.length < MIN_DIGEST_KEY_BYTES) {
    throw new RetargetSafeError(`refused: ${trailFile}.key is not a valid digest key`);
  }
  return key;
}

const modelRef = z.object({ provider: z.string(), model: z.string() });
const facet = z.object({ count: z.number(), digest: z.string().regex(/^[0-9a-f]{64}$/) });
const observation = z.object({
  provider: z.string().nullable(),
  model: z.string().nullable(),
  parameterModel: z.string().nullable(),
  version: z.number().nullable(),
  updatedAt: z.string().nullable(),
  facets: z.object({
    tools: facet,
    mcp: facet,
    files: facet,
    graph: facet,
    parameters: facet,
    document: facet,
  }),
});
const recordSchema = z.object({
  at: z.string(),
  mode: z.enum(['plan', 'apply', 'rollback', 'verify', 'resolve']),
  stack: z.string(),
  origin: z.string(),
  tenantId: z.string().nullable(),
  digestKeyId: z.string(),
  id: z.string(),
  outcome: z.enum([
    'writing',
    'planned',
    'skipped',
    'blocked',
    'migrated',
    'failed',
    'rolled_back',
    'rollback_incomplete',
    'not_attempted',
    'verified',
    'verify_failed',
    'resolved',
  ]),
  reasons: z.array(z.string()),
  warnings: z.array(z.string()),
  from: modelRef.nullable(),
  target: modelRef.nullable(),
  before: observation.nullable(),
  after: observation.nullable(),
});

function parseRecord(line: string): TrailRecord | null {
  try {
    const parsed = recordSchema.safeParse(JSON.parse(line));
    return parsed.success ? (parsed.data as TrailRecord) : null;
  } catch {
    return null;
  }
}

/**
 * A trail that does not exist yet is empty; any malformed line refuses the whole file. Every
 * record is written as one line ending in a newline, so an unterminated last line is a write
 * cut short (a crash, a full disk): it is refused with its own code, and
 * docs/agent-retarget-cli.md describes the controlled recovery. It is never skipped silently:
 * the next append would glue a record onto it.
 */
export function readTrail(file: string): TrailRecord[] {
  const target = assertOutsideRepository(file);
  if (!fs.existsSync(target)) return [];
  const content = readNoFollow(target).toString('utf8');
  const lines = content.split('\n');
  const tail = lines.pop() ?? '';
  if (tail.trim().length > 0) {
    throw new RetargetSafeError(
      `invalid_trail: torn_tail: line ${lines.length + 1} was cut short; see the recovery steps`,
    );
  }
  return lines
    .filter((line) => line.trim().length > 0)
    .map((line, index) => {
      const record = parseRecord(line);
      if (record == null) {
        throw new RetargetSafeError(`invalid_trail: line ${index + 1} is not a trail record`);
      }
      return record;
    });
}

/**
 * Replaces a session file atomically (temporary sibling, fsync, rename) with owner-only mode,
 * so a refresh that rotated the cookie is not lost between commands.
 */
export function writeSecretFile(file: string, content: string): void {
  const target = assertOutsideRepository(file);
  const temporary = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${randomBytes(6).toString('hex')}.tmp`,
  );
  const fd = fs.openSync(temporary, createFlags(), 0o600);
  try {
    fs.writeSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temporary, target);
}
