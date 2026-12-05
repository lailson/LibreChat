import type { RetargetList, TrailRecord } from './types';
import type { RetargetSession } from './session';
import type { RetargetCliDeps } from './cli';
import type { HttpRequest } from './http';
import { runRetargetCli, parseRetargetArgs } from './cli';

const LIST: RetargetList = {
  stack: 'canary',
  origin: 'https://stack.example',
  tenantId: null,
  target: { provider: 'openAI', model: 'gpt-6-luna' },
  agents: [
    { id: 'agent_a', from: { provider: 'openAI', model: 'gpt-5.4-mini' } },
    { id: 'agent_b', from: { provider: 'openAI', model: 'gpt-5.4-mini' } },
  ],
};

/** A tiny HTTP stand-in for the two read routes and the PATCH route. */
function fakeStack() {
  const agents = new Map(
    LIST.agents.map((entry) => [
      entry.id,
      { id: entry.id, ...entry.from, tools: [], version: 1, updatedAt: '2026-01-01T00:00:00.000Z' },
    ]),
  );
  const methods: string[] = [];
  const request: HttpRequest = async (method, path, body) => {
    methods.push(method);
    if (path === '/api/models')
      return { status: 200, body: { openAI: ['gpt-5.4-mini', 'gpt-6-luna'] } };
    const id = path.split('/')[3];
    const agent = agents.get(id);
    if (!agent) return { status: 404, body: {} };
    if (method === 'GET') return { status: 200, body: agent };
    /** The agents API's precondition: the write lands only on the revision it was decided on. */
    const { expected, ...update } = body as { expected: { version: number; updatedAt: string } };
    if (expected.version !== agent.version || expected.updatedAt !== agent.updatedAt) {
      return { status: 409, body: {} };
    }
    /** The probe: nothing to write, the precondition checked and confirmed. */
    if (Object.keys(update).length === 0) {
      return { status: 200, body: agent, headers: { 'x-agent-precondition': 'applied' } };
    }
    const next = {
      ...agent,
      ...update,
      version: agent.version + 1,
      updatedAt: `t${agent.version}`,
    };
    agents.set(id, next);
    return { status: 200, body: next, headers: { 'x-agent-precondition': 'applied' } };
  };
  return { agents, methods, request };
}

function deps(stack = fakeStack(), trail: TrailRecord[] = [], tenantId: string | null = null) {
  const lines: string[] = [];
  const sessions: Array<{ readOnly: boolean }> = [];
  const d: RetargetCliDeps = {
    async openSession(_url, options): Promise<RetargetSession> {
      sessions.push(options);
      const guarded: HttpRequest = (method, path, body) => {
        if (options.readOnly && method !== 'GET') throw new Error('read-only session');
        return stack.request(method, path, body);
      };
      return { request: guarded, identity: { tenantId }, close: async () => undefined };
    },
    out: (line) => lines.push(line),
    loadList: () => structuredClone(LIST),
    openSink: () => (record) => void trail.push(record),
    loadTrail: () => trail.slice(),
    openKey: () => Buffer.alloc(32, 5),
  };
  return { d, lines, sessions, stack, trail };
}

const BASE = ['--list', '/l.json', '--trail', '/t.jsonl', '--base-url', 'https://stack.example'];

describe('retarget CLI', () => {
  it('plans through a read-only session', async () => {
    const { d, sessions, stack, lines } = deps();

    const code = await runRetargetCli(['plan', ...BASE], d);

    expect(code).toBe(0);
    expect(sessions).toEqual([{ readOnly: true }]);
    expect(new Set(stack.methods)).toEqual(new Set(['GET']));
    expect(lines[lines.length - 1]).toBe('summary: planned=2');
  });

  it('refuses to apply without confirming the list stack', async () => {
    const { d, sessions } = deps();

    const code = await runRetargetCli(['apply', ...BASE, '--confirm', 'production'], d);

    expect(code).toBe(1);
    expect(sessions).toHaveLength(0);
  });

  it('applies nothing that the reviewed plan did not cover', async () => {
    const ctx = deps();

    const code = await runRetargetCli(['apply', ...BASE, '--confirm', 'canary'], ctx.d);

    expect(code).toBe(2);
    expect(ctx.stack.methods).not.toContain('PATCH');
    expect(ctx.lines).toContain('agent_a blocked not_planned');
  });

  it('applies a canary subset; verify certifies the stack only once every agent moved', async () => {
    const ctx = deps();
    await runRetargetCli(['plan', ...BASE], ctx.d);

    const canary = await runRetargetCli(
      ['apply', ...BASE, '--confirm', 'canary', '--only', 'agent_b'],
      ctx.d,
    );
    const partial = await runRetargetCli(['verify', ...BASE], ctx.d);
    await runRetargetCli(['apply', ...BASE, '--confirm', 'canary'], ctx.d);
    const full = await runRetargetCli(['verify', ...BASE], ctx.d);

    expect(canary).toBe(0);
    expect(partial).toBe(2);
    expect(ctx.lines).toContain('agent_a verify_failed not_migrated:none');
    expect(full).toBe(0);
    expect(ctx.stack.agents.get('agent_a')!.model).toBe('gpt-6-luna');
  });

  it('refuses a session authenticated in another tenant', async () => {
    const ctx = deps(fakeStack(), [], 'tenant-b');

    const code = await runRetargetCli(['plan', ...BASE], ctx.d);

    expect(code).toBe(1);
    expect(ctx.stack.methods).toHaveLength(0);
    expect(ctx.trail).toHaveLength(0);
  });

  it('rolls back one agent from its trail record', async () => {
    const ctx = deps();
    await runRetargetCli(['plan', ...BASE], ctx.d);
    await runRetargetCli(['apply', ...BASE, '--confirm', 'canary'], ctx.d);

    const code = await runRetargetCli(
      ['rollback', ...BASE, '--confirm', 'canary', '--agent', 'agent_a'],
      ctx.d,
    );

    expect(code).toBe(0);
    expect(ctx.stack.agents.get('agent_a')!.model).toBe('gpt-5.4-mini');
    expect(ctx.stack.agents.get('agent_b')!.model).toBe('gpt-6-luna');
  });

  it('refuses a base URL other than the origin bound to the list', async () => {
    const { d, sessions } = deps();

    const code = await runRetargetCli(
      ['plan', '--list', '/l.json', '--trail', '/t.jsonl', '--base-url', 'https://other.example'],
      d,
    );

    expect(code).toBe(1);
    expect(sessions).toHaveLength(0);
  });

  it('verify with an empty trail is not a success', async () => {
    const { d } = deps();

    expect(await runRetargetCli(['verify', ...BASE], d)).toBe(2);
  });

  it('rejects --only ids outside the list', async () => {
    const { d, sessions } = deps();

    expect(
      await runRetargetCli(['apply', ...BASE, '--confirm', 'canary', '--only', 'agent_z'], d),
    ).toBe(1);
    expect(sessions).toHaveLength(0);
  });

  it.each([
    [['plan', '--list', 'l', '--trail', 't', '--base-url', 'http://stack.example'], 'https'],
    [['drop', ...BASE], 'mode'],
    [['rollback', ...BASE], '--agent'],
    [['apply', ...BASE, '--max-failures', '1.5'], 'max-failures'],
  ])('rejects invalid arguments %#', (argv, fragment) => {
    const result = parseRetargetArgs(argv);

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain(fragment);
  });
});
