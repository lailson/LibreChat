import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TrailRecord } from './types';
import { loadRetargetList, openTrail, readTrail } from './trail';

const record: TrailRecord = {
  at: '2026-01-01T00:00:00.000Z',
  mode: 'plan',
  stack: 'canary',
  id: 'agent_a',
  outcome: 'planned',
  reasons: [],
  warnings: [],
  from: null,
  target: null,
  before: null,
  after: null,
};

describe('retarget local files', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'retarget-'));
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

  it('refuses to write a trail inside a git working tree', () => {
    fs.mkdirSync(path.join(root, '.git'));
    fs.mkdirSync(path.join(root, 'nested'));

    expect(() => openTrail(path.join(root, 'nested', 'trail.jsonl'))).toThrow(
      'inside a git working tree',
    );
  });

  it('refuses to read a list inside a git working tree', () => {
    fs.writeFileSync(path.join(root, '.git'), 'gitdir: elsewhere');
    const file = path.join(root, 'list.json');
    fs.writeFileSync(file, '{}');

    expect(() => loadRetargetList(file)).toThrow('inside a git working tree');
  });

  it('loads and validates a list', () => {
    const file = path.join(root, 'list.json');
    const list = {
      stack: 'canary',
      target: { provider: 'openAI', model: 'gpt-6-luna' },
      agents: [{ id: 'agent_a', from: { provider: 'openAI', model: 'gpt-5.4-mini' } }],
    };
    fs.writeFileSync(file, JSON.stringify(list));

    expect(loadRetargetList(file)).toEqual(list);
  });

  it('reports an invalid list without echoing its content', () => {
    const file = path.join(root, 'list.json');
    fs.writeFileSync(file, JSON.stringify({ stack: 'canary', target: {}, agents: [], extra: 'x' }));

    expect(() => loadRetargetList(file)).toThrow(/^invalid_list/);
  });
});
