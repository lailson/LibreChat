import type {
  TrailRecord,
  RetargetList,
  AgentRevision,
  AgentSnapshot,
  RetargetGateway,
  AgentModelUpdate,
} from './types';
import type { RetargetSession } from './session';
import type { RetargetCliDeps } from './cli';
import type { HttpResponse } from './http';
import { planRetarget, applyRetarget, resolveRetarget, rollbackRetarget } from './engine';
import { RetargetGatewayError } from './types';
import { verifyRetarget } from './verify';
import { runRetargetCli } from './cli';

/**
 * Regression cases for the committee review of the second head. Each test reproduces one
 * blocker with synthetic data; the stand-in enforces the PATCH precondition the way the agents
 * API does (docs/agent-update-precondition.md).
 */
const SOURCE = { provider: 'openAI', model: 'gpt-5.4-mini' };
const TARGET = { provider: 'openAI', model: 'gpt-6-luna' };
const THIRD = { provider: 'openAI', model: 'gpt-4o' };
const KEY = Buffer.alloc(32, 17);

/** The last element, without `Array.prototype.at` (the package targets ES2021). */
const last = <T>(items: T[]): T | undefined => items[items.length - 1];

class CasApi implements RetargetGateway {
  agent: AgentSnapshot = {
    id: 'agent_a',
    ...SOURCE,
    version: 1,
    updatedAt: '2026-12-01T00:00:00.001Z',
    tools: ['file_search'],
    model_parameters: { max_tokens: 512 },
  };

  writes: Array<{ update: AgentModelUpdate; expected: AgentRevision }> = [];

  /** Runs once, right before the next write is evaluated, as a concurrent editor would. */
  beforeNextWrite?: () => void;
  private clock = 1;

  edit(fields: Partial<AgentSnapshot>): void {
    this.clock += 1;
    this.agent = {
      ...this.agent,
      ...fields,
      version: (this.agent.version ?? 0) + 1,
      updatedAt: new Date(Date.UTC(2026, 11, 1) + this.clock).toISOString(),
    };
  }

  async getAgent(_id: string): Promise<AgentSnapshot | null> {
    return structuredClone(this.agent);
  }

  async getCatalog() {
    return { openAI: [SOURCE.model, TARGET.model, THIRD.model] };
  }

  /** The agents API announces the precondition on its read; this stand-in always checks it. */
  async readAgent(id: string) {
    return { agent: await this.getAgent(id), preconditionSupported: true };
  }

  private matches(expected: AgentRevision): boolean {
    const current = this.agent;
    return (
      expected != null &&
      expected.version === current.version &&
      expected.updatedAt === current.updatedAt &&
      expected.provider === current.provider &&
      expected.model === (current.model ?? null)
    );
  }

  async updateAgent(_id: string, update: AgentModelUpdate, expected: AgentRevision) {
    const hook = this.beforeNextWrite;
    this.beforeNextWrite = undefined;
    hook?.();
    if (!this.matches(expected)) throw new RetargetGatewayError('rejected', 'precondition_failed');
    this.writes.push({ update: structuredClone(update), expected: structuredClone(expected) });
    this.edit({ ...update });
  }
}

const list = (target = TARGET): RetargetList => ({
  stack: 'canary',
  origin: 'https://stack.example',
  tenantId: null,
  target,
  agents: [{ id: 'agent_a', from: SOURCE }],
});

function setup() {
  const api = new CasApi();
  const trail: TrailRecord[] = [];
  const options = {
    digestKey: KEY,
    sink: (record: TrailRecord) => void trail.push(record),
    sleep: async () => undefined,
  };
  const apply = (l = list(), extra: Record<string, unknown> = {}) =>
    applyRetarget(l, api, { ...options, trail: trail.slice(), ...extra });
  return { api, trail, options, apply };
}

describe('the reviewed plan binds the approved source and target', () => {
  it('does not let a plan for one target authorize another', async () => {
    const { api, trail, options, apply } = setup();
    await planRetarget(list(), api, options);

    const result = await apply(list(THIRD));

    expect(api.writes).toHaveLength(0);
    expect(result.ok).toBe(false);
    expect(last(trail)).toMatchObject({ outcome: 'blocked', reasons: ['plan_target_mismatch'] });
  });

  it('does not verify a migration recorded for another target', async () => {
    const { api, trail, options, apply } = setup();
    await planRetarget(list(), api, options);
    await apply();

    const verified = await verifyRetarget(list(THIRD), trail.slice(), api, options);

    expect(verified.ok).toBe(false);
    expect(last(trail)?.reasons).toContain('target_mismatch');
  });
});

describe('a failure that needs manual review stays pending', () => {
  it('blocks a later apply and verify until an operator resolves it', async () => {
    const { api, trail, options, apply } = setup();
    await planRetarget(list(), api, options);
    /** The editor picks the target model themselves and drops a tool, between read and write. */
    api.beforeNextWrite = () => api.edit({ ...TARGET, tools: [] });

    const first = await apply();
    const second = await apply();
    const verified = await verifyRetarget(list(), trail.slice(), api, options);

    expect(first.ok).toBe(false);
    expect(api.writes).toHaveLength(0);
    expect(second.ok).toBe(false);
    expect(second.counts).toEqual({ blocked: 1 });
    expect(last(trail.filter((r) => r.mode === 'apply'))?.reasons).toContain(
      'manual_review_pending',
    );
    expect(verified.ok).toBe(false);

    /** A third run must not wash it either: the block itself keeps the review pending. */
    const third = await apply();
    expect(third.counts).toEqual({ blocked: 1 });
  });

  it('lets the run continue after an explicit resolution and a fresh plan', async () => {
    const { api, trail, options, apply } = setup();
    await planRetarget(list(), api, options);
    api.beforeNextWrite = () => api.edit({ ...TARGET, tools: [] });
    await apply();

    const resolved = await resolveRetarget(list(), 'agent_a', api, {
      ...options,
      trail: trail.slice(),
    });
    await planRetarget(list(), api, options);
    const again = await apply();
    const verified = await verifyRetarget(list(), trail.slice(), api, options);

    expect(resolved).toMatchObject({ mode: 'resolve', outcome: 'resolved' });
    expect(again.counts).toEqual({ skipped: 1 });
    expect(verified.ok).toBe(true);
  });

  it('refuses to resolve an agent outside the list', async () => {
    const { api, options } = setup();
    await expect(
      resolveRetarget(list(), 'agent_other', api, { ...options, trail: [] }),
    ).rejects.toThrow('not in the list');
  });
});

describe('verify compares a skipped agent with the baseline it recorded', () => {
  it('fails when a preserved facet changed after the skip', async () => {
    const { api, trail, options, apply } = setup();
    api.agent = { ...api.agent, ...TARGET };
    await apply();
    expect(last(trail)?.before?.facets.tools.count).toBe(1);

    api.edit({ tools: [] });
    const verified = await verifyRetarget(list(), trail.slice(), api, options);

    expect(verified.ok).toBe(false);
    expect(last(trail)?.reasons).toContain('preserved_changed:tools');
  });
});

describe('a timed-out PATCH that still runs on the server', () => {
  it('cannot undo a later clean rollback, because it carries the revision it was decided on', async () => {
    const { api, trail, options, apply } = setup();
    await planRetarget(list(), api, options);
    const update = api.updateAgent.bind(api);
    let delayed: (() => Promise<void>) | undefined;
    let first = true;
    api.updateAgent = async (id, body, expected) => {
      if (first) {
        first = false;
        delayed = () => update(id, body, expected);
        throw new RetargetGatewayError('uncertain', 'network');
      }
      await update(id, body, expected);
    };

    /** The lost answer stops the run without a retry; the next apply writes again. */
    const stopped = await apply();
    expect(stopped.halted).toBe(true);
    expect((await apply()).ok).toBe(true);
    const migrated = trail.find((r) => r.outcome === 'migrated') as TrailRecord;
    expect((await rollbackRetarget(list(), migrated, api, options)).outcome).toBe('rolled_back');

    await expect(delayed?.()).rejects.toThrow('precondition_failed');
    expect(api.agent.model).toBe(SOURCE.model);
    expect(api.writes.map((w) => w.update.model)).toEqual([TARGET.model, SOURCE.model]);
  });

  it('on a handler without the precondition, the late PATCH is the only unprotected write', async () => {
    const { api, trail, options, apply } = setup();
    await planRetarget(list(), api, options);
    const update = api.updateAgent.bind(api);
    let sent = 0;
    let delayed: (() => void) | undefined;
    api.updateAgent = async (_id, body) => {
      sent += 1;
      /** Lands later, unconditionally, wherever the agent is by then. */
      delayed = () => api.edit({ ...body });
      throw new RetargetGatewayError('uncertain', 'timeout');
    };

    const first = await apply();
    delayed?.();
    api.updateAgent = update;
    const second = await apply();

    expect(sent).toBe(1);
    expect(first.halted).toBe(true);
    expect(last(trail)?.reasons).toContain('reconciled_intent');
    expect(second.ok).toBe(true);
    expect(api.writes).toEqual([]);
  });

  it('sends the revision of the observation the write was decided on', async () => {
    const { api, options, apply } = setup();
    await planRetarget(list(), api, options);
    await apply();

    expect(api.writes[0].expected).toEqual({
      updatedAt: '2026-12-01T00:00:00.001Z',
      version: 1,
      provider: SOURCE.provider,
      model: SOURCE.model,
    });
  });

  it('keeps a concurrent model choice instead of overwriting it', async () => {
    const { api, trail, options, apply } = setup();
    await planRetarget(list(), api, options);
    api.beforeNextWrite = () => api.edit({ ...THIRD, model_parameters: { max_tokens: 1024 } });

    const result = await apply();

    expect(result.ok).toBe(false);
    expect(api.writes).toHaveLength(0);
    expect(api.agent.model).toBe(THIRD.model);
    expect(last(trail)?.reasons).toContain('write_rejected:precondition_failed');
  });
});

describe('a server that did not apply the precondition', () => {
  it('stops the whole run, whatever the failure budget', async () => {
    const { api, trail, options } = setup();
    const two: RetargetList = {
      ...list(),
      agents: [
        { id: 'agent_a', from: SOURCE },
        { id: 'agent_b', from: SOURCE },
      ],
    };
    api.getAgent = async (id: string) => structuredClone({ ...api.agent, id });
    await planRetarget(two, api, options);
    let patches = 0;
    api.updateAgent = async () => {
      patches += 1;
      throw new RetargetGatewayError('unprotected', 'precondition_not_applied');
    };

    const result = await applyRetarget(two, api, {
      ...options,
      trail: trail.slice(),
      maxFailures: 5,
    });

    expect(patches).toBe(1);
    expect(result.halted).toBe(true);
    expect(trail.find((r) => r.id === 'agent_a' && r.outcome === 'failed')?.reasons).toEqual(
      expect.arrayContaining(['precondition_not_applied', 'manual_review_version_history']),
    );
    expect(last(trail)).toMatchObject({ id: 'agent_b', outcome: 'not_attempted' });
  });
});

describe('CLI', () => {
  function cliDeps(
    api: CasApi,
    trail: TrailRecord[],
    options: { digestKey: Buffer; sink: (r: TrailRecord) => void },
    close: () => Promise<void> = async () => undefined,
  ): { out: string[]; deps: RetargetCliDeps & { openSession: () => Promise<RetargetSession> } } {
    const out: string[] = [];
    return {
      out,
      deps: {
        loadList: () => list(),
        loadTrail: () => trail.slice(),
        openKey: () => options.digestKey,
        openSink: () => options.sink,
        out: (line: string) => void out.push(line),
        openSession: async () => ({
          identity: { tenantId: null },
          close,
          request: async (
            method: 'GET' | 'PATCH',
            path: string,
            body?: unknown,
          ): Promise<HttpResponse> => {
            if (method === 'PATCH') {
              const { expected, ...update } = body as AgentModelUpdate & {
                expected: AgentRevision;
              };
              try {
                await api.updateAgent('agent_a', update, expected);
              } catch {
                return { status: 409, body: {}, headers: {} };
              }
              return { status: 200, body: {}, headers: { 'x-agent-precondition': 'applied' } };
            }
            return {
              status: 200,
              body: path === '/api/models' ? await api.getCatalog() : await api.getAgent('agent_a'),
              headers: { 'x-agent-precondition': 'supported' },
            };
          },
        }),
      },
    };
  }

  const args = (mode: string, ...rest: string[]) => [
    mode,
    '--list',
    'l.json',
    '--trail',
    't.jsonl',
    '--base-url',
    'https://stack.example',
    '--confirm',
    'canary',
    ...rest,
  ];

  it('rolls back from the migration even after a later no-op apply', async () => {
    const { api, trail, options, apply } = setup();
    await planRetarget(list(), api, options);
    await apply();
    await apply();
    expect(last(trail.filter((r) => r.mode === 'apply'))?.outcome).toBe('skipped');

    const { deps } = cliDeps(api, trail, options);
    const code = await runRetargetCli(args('rollback', '--agent', 'agent_a'), deps);

    expect(code).toBe(0);
    expect(api.agent.model).toBe(SOURCE.model);
  });

  it('does not roll back twice from the same migration', async () => {
    const { api, trail, options, apply } = setup();
    await planRetarget(list(), api, options);
    await apply();
    const { deps } = cliDeps(api, trail, options);
    expect(await runRetargetCli(args('rollback', '--agent', 'agent_a'), deps)).toBe(0);
    api.edit({ ...TARGET });

    const again = await runRetargetCli(args('rollback', '--agent', 'agent_a'), deps);

    expect(again).toBe(2);
    expect(api.agent.model).toBe(TARGET.model);
  });

  it('reports a write run as incomplete, not refused, when closing the session fails', async () => {
    const { api, trail, options } = setup();
    await planRetarget(list(), api, options);
    const { deps, out } = cliDeps(api, trail, options, async () => {
      throw new Error('synthetic close failure with session data');
    });

    const code = await runRetargetCli(args('apply'), deps);

    expect(api.writes).toHaveLength(1);
    expect(code).toBe(2);
    expect(out.join('\n')).not.toContain('session data');
  });

  it('records an explicit resolution through a read-only session', async () => {
    const { api, trail, options } = setup();
    let readOnly: boolean | undefined;
    const { deps } = cliDeps(api, trail, options);
    const code = await runRetargetCli(args('resolve', '--agent', 'agent_a'), {
      ...deps,
      openSession: async (_url: string, opts: { readOnly: boolean }) => {
        readOnly = opts.readOnly;
        return deps.openSession();
      },
    });

    expect(code).toBe(0);
    expect(readOnly).toBe(true);
    expect(last(trail)).toMatchObject({ mode: 'resolve', outcome: 'resolved', id: 'agent_a' });
  });
});
