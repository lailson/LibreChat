import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TrailRecord } from './types';
import {
  readTrail,
  openTrail,
  openDigestKey,
  writeSecretFile,
  loadRetargetList,
  assertSecretFile,
} from './trail';

const record: TrailRecord = {
  at: '2026-01-01T00:00:00.000Z',
  mode: 'plan',
  stack: 'canary',
  origin: 'https://stack.example',
  tenantId: null,
  digestKeyId: 'abcdef0123456789',
  id: 'agent_a',
  outcome: 'planned',
  reasons: [],
  warnings: [],
  from: null,
  target: null,
  before: null,
  after: null,
};

const LIST = {
  stack: 'canary',
  origin: 'https://stack.example',
  tenantId: null,
  target: { provider: 'openAI', model: 'gpt-6-luna' },
  agents: [{ id: 'agent_a', from: { provider: 'openAI', model: 'gpt-5.4-mini' } }],
};

describe('retarget local files', () => {
  let root: string;
  let repo: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'retarget-'));
    repo = path.join(root, 'repo');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('appends JSON lines readable by the owner only', async () => {
    const file = path.join(root, 'trail.jsonl');
    const sink = openTrail(file);

    await sink(record);
    await sink({ ...record, id: 'agent_b' });

    expect(readTrail(file).map((r) => r.id)).toEqual(['agent_a', 'agent_b']);
    expect(fs.statSync(file).mode & 0o077).toBe(0);
  });

  it('reads a missing trail as empty', () => {
    expect(readTrail(path.join(root, 'none.jsonl'))).toEqual([]);
  });

  it('refuses a trail with a malformed record, naming only the line', () => {
    const file = path.join(root, 'trail.jsonl');
    fs.writeFileSync(file, `${JSON.stringify(record)}\n{"id":"agent_a","secret":"x"}\n`);

    expect(() => readTrail(file)).toThrow('invalid_trail: line 2 is not a trail record');
  });

  it('refuses to write a trail inside a git working tree', () => {
    fs.mkdirSync(path.join(repo, 'nested'));

    expect(() => openTrail(path.join(repo, 'nested', 'trail.jsonl'))).toThrow(
      'inside a git working tree',
    );
  });

  it('refuses a trail path that is a symlink into a repository', () => {
    const link = path.join(root, 'trail.jsonl');
    fs.symlinkSync(path.join(repo, 'trail.jsonl'), link);

    expect(() => openTrail(link)).toThrow(/^refused: .* is a symbolic link$/);
    expect(() => readTrail(link)).toThrow(/^refused: .* is a symbolic link$/);
    expect(fs.existsSync(path.join(repo, 'trail.jsonl'))).toBe(false);
  });

  it('refuses a trail under a symlinked directory that resolves into a repository', () => {
    const linkedDir = path.join(root, 'outside');
    fs.symlinkSync(repo, linkedDir);

    expect(() => openTrail(path.join(linkedDir, 'trail.jsonl'))).toThrow(
      'inside a git working tree',
    );
    expect(fs.existsSync(path.join(repo, 'trail.jsonl'))).toBe(false);
  });

  it('refuses to read a list inside a git working tree', () => {
    const file = path.join(repo, 'list.json');
    fs.writeFileSync(file, JSON.stringify(LIST));

    expect(() => loadRetargetList(file)).toThrow('inside a git working tree');
  });

  it('loads and validates a list, normalizing its origin', () => {
    const file = path.join(root, 'list.json');
    fs.writeFileSync(file, JSON.stringify({ ...LIST, origin: 'https://stack.example/' }));

    expect(loadRetargetList(file)).toEqual(LIST);
  });

  it.each([
    [{ ...LIST, extra: 'x' }],
    [{ ...LIST, origin: 'http://stack.example' }],
    [{ ...LIST, origin: 'https://stack.example/api' }],
    [{ ...LIST, tenantId: undefined }],
  ])('reports an invalid list without echoing its content %#', (input) => {
    const file = path.join(root, 'list.json');
    fs.writeFileSync(file, JSON.stringify(input));

    expect(() => loadRetargetList(file)).toThrow(/^invalid_list/);
  });

  it('creates one owner-only digest key per trail and reuses it', () => {
    const trail = path.join(root, 'trail.jsonl');

    const first = openDigestKey(trail);
    const second = openDigestKey(trail);

    expect(first.length).toBe(32);
    expect(second.equals(first)).toBe(true);
    expect(fs.statSync(`${trail}.key`).mode & 0o077).toBe(0);
  });

  it('refuses a digest key other users can read', () => {
    const trail = path.join(root, 'trail.jsonl');
    fs.writeFileSync(`${trail}.key`, Buffer.alloc(32, 1), { mode: 0o644 });

    expect(() => openDigestKey(trail)).toThrow('readable by other users');
  });

  describe('session files', () => {
    it('replaces a secret file atomically and owner-only', () => {
      const file = path.join(root, 'state.json');
      fs.writeFileSync(file, 'old', { mode: 0o600 });

      writeSecretFile(file, '{"cookies":[]}');

      expect(fs.readFileSync(file, 'utf8')).toBe('{"cookies":[]}');
      expect(fs.statSync(file).mode & 0o077).toBe(0);
      expect(fs.readdirSync(root).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    });

    it.each([
      ['inside a repository', (dir: string, repoDir: string) => path.join(repoDir, 's.json')],
      [
        'a symlink',
        (dir: string) => {
          const target = path.join(dir, 'real.json');
          fs.writeFileSync(target, '{}', { mode: 0o600 });
          fs.symlinkSync(target, path.join(dir, 'link.json'));
          return path.join(dir, 'link.json');
        },
      ],
      [
        'group-readable',
        (dir: string) => {
          fs.writeFileSync(path.join(dir, 'open.json'), '{}', { mode: 0o640 });
          return path.join(dir, 'open.json');
        },
      ],
      ['missing', (dir: string) => path.join(dir, 'missing.json')],
    ])('refuses a session file that is %s', (_label, make) => {
      const file = make(root, repo);
      if (file.startsWith(repo)) fs.writeFileSync(file, '{}', { mode: 0o600 });

      expect(() => assertSecretFile(file)).toThrow(/^refused/);
    });
  });
});
