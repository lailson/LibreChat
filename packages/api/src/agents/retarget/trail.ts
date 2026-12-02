import fs from 'node:fs';
import path from 'node:path';
import type { RetargetList, TrailRecord, TrailSink } from './types';
import { parseRetargetList } from './list';

/**
 * The list and the trail name real agents of a real stack, so they must never land in a
 * repository. Walking up for `.git` (a directory, or a file in a worktree) is a cheap guard
 * against writing them into a checkout by accident.
 */
export function assertOutsideRepository(file: string): void {
  let dir = path.dirname(path.resolve(file));
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) {
      throw new Error(
        `refused: ${file} is inside a git working tree; keep it local and unversioned`,
      );
    }
    const parent = path.dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}

export function loadRetargetList(file: string): RetargetList {
  assertOutsideRepository(file);
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    /** The parser's message quotes the input; keep list content off the terminal. */
    throw new Error('invalid_list: not valid JSON');
  }
  const parsed = parseRetargetList(raw);
  if (!parsed.ok) {
    throw new Error(`${parsed.error.code}: ${parsed.error.message}`);
  }
  return parsed.value;
}

/** Append-only JSON lines, created owner-only; each record is flushed before the next agent. */
export function openTrail(file: string): TrailSink {
  assertOutsideRepository(file);
  const fd = fs.openSync(file, 'a', 0o600);
  fs.fchmodSync(fd, 0o600);
  return (record: TrailRecord) => {
    fs.writeSync(fd, `${JSON.stringify(record)}\n`);
    fs.fsyncSync(fd);
  };
}

export function readTrail(file: string): TrailRecord[] {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as TrailRecord);
}
