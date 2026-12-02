import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { RetargetList, TrailRecord, TrailSink } from './types';
import { MIN_DIGEST_KEY_BYTES } from './fingerprint';
import { RetargetSafeError } from './types';
import { parseRetargetList } from './list';

const { O_APPEND, O_CREAT, O_EXCL, O_NOFOLLOW, O_RDONLY, O_WRONLY } = fs.constants;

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

/** Refuses anything but a regular file only its owner can read: it holds a session or a key. */
export function assertOwnerOnly(file: string): void {
  const stat = fs.lstatSync(file);
  if (!stat.isFile()) {
    throw new RetargetSafeError(`refused: ${file} is not a regular file`);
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
  const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW);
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
 */
export function openTrail(file: string): TrailSink {
  const target = assertOutsideRepository(file);
  const fd = fs.openSync(target, O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW, 0o600);
  fs.fchmodSync(fd, 0o600);
  return (record: TrailRecord) => {
    fs.writeSync(fd, `${JSON.stringify(record)}\n`);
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
    const fd = fs.openSync(target, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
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
  mode: z.enum(['plan', 'apply', 'rollback', 'verify']),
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
  ]),
  reasons: z.array(z.string()),
  warnings: z.array(z.string()),
  from: modelRef.nullable(),
  target: modelRef.nullable(),
  before: observation.nullable(),
  after: observation.nullable(),
});

/** A trail that does not exist yet is empty; any malformed line refuses the whole file. */
export function readTrail(file: string): TrailRecord[] {
  const target = assertOutsideRepository(file);
  if (!fs.existsSync(target)) return [];
  return readNoFollow(target)
    .toString('utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line, index) => {
      let parsed;
      try {
        parsed = recordSchema.safeParse(JSON.parse(line));
      } catch {
        parsed = null;
      }
      if (!parsed?.success) {
        throw new RetargetSafeError(`invalid_trail: line ${index + 1} is not a trail record`);
      }
      return parsed.data as TrailRecord;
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
  const fd = fs.openSync(temporary, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
  try {
    fs.writeSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temporary, target);
}
