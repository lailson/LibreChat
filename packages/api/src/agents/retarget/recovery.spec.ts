import type {
  TrailRecord,
  RetargetList,
  AgentRevision,
  AgentSnapshot,
  RetargetGateway,
  AgentModelUpdate,
} from './types';
import { planRetarget, applyRetarget, rollbackRetarget, rollbackSourceRecord } from './engine';
import { RetargetGatewayError } from './types';
import { verifyRetarget } from './verify';

/**
 * Regression cases for the committee review of c02a3870ab (Fable and GLM): interrupted runs,
 * late PATCHes of the tool's own retry, servers that ignore the precondition, and the
 * rollback's own intent. The stand-in enforces the PATCH precondition the way the agents API
 * does; `legacy` makes it behave like a server without conditional updates.
 */
const SOURCE = { provider: 'openAI', model: 'gpt-5.4-mini' };
const TARGET = { provider: 'openAI', model: 'gpt-6-luna' };
const KEY = Buffer.alloc(32, 17);
const MANUAL_REVIEW = 'manual_review_version_history';
const WRITE_UNCONFIRMED = 'write_unconfirmed';

const last = <T>(items: T[]): T | undefined => items[items.length - 1];

class Fleet implements RetargetGateway {
  agents: Record<string, AgentSnapshot> = {};
  writes: Array<{ id: string; update: AgentModelUpdate }> = [];
  probes: string[] = [];
  /** Probes, intents and writes in the order they happened. */
  events: string[] = [];
  /**
   * A server without conditional updates: its agent read does not announce the precondition,
   * and a PATCH ignores `expected` and writes unconditionally, without the header.
   */
  legacy = false;
  private clock = 1;

  constructor(ids: string[]) {
    for (const id of ids) {
      this.agents[id] = {
        id,
        ...SOURCE,
        version: 1,
        updatedAt: '2026-12-01T00:00:00.001Z',
        tools: ['file_search'],
        model_parameters: { max_tokens: 512 },
      };
    }
  }

  edit(id: string, fields: Partial<AgentSnapshot>): void {
    this.clock += 1;
    const agent = this.agents[id];
    this.agents[id] = {
      ...agent,
      ...fields,
      version: (agent.version ?? 0) + 1,
      updatedAt: new Date(Date.UTC(2026, 11, 1) + this.clock).toISOString(),
    };
  }

  private matches(id: string, expected: AgentRevision): boolean {
    const current = this.agents[id];
    return (
      expected.version === current.version &&
      expected.updatedAt === current.updatedAt &&
      expected.provider === current.provider &&
      expected.model === (current.model ?? null)
    );
  }

  async getAgent(id: string): Promise<AgentSnapshot | null> {
    return this.agents[id] ? structuredClone(this.agents[id]) : null;
  }

  async getCatalog() {
    return { openAI: [SOURCE.model, TARGET.model] };
  }

  /** A read, as the agents API's `GET /expanded` with its capability header: never writes. */
  async checkPreconditionSupport(id: string): Promise<void> {
    this.probes.push(id);
    this.events.push(`probe:${id}`);
    if (this.legacy) throw new RetargetGatewayError('unprotected', 'precondition_unsupported');
  }

  async updateAgent(id: string, update: AgentModelUpdate, expected: AgentRevision) {
    this.events.push(`patch:${id}`);
    if (this.legacy) {
      this.writes.push({ id, update });
      this.edit(id, { ...update });
      throw new RetargetGatewayError('unprotected', 'precondition_not_applied');
    }
    if (!this.matches(id, expected)) {
      throw new RetargetGatewayError('rejected', 'precondition_failed');
    }
    this.writes.push({ id, update });
    this.edit(id, { ...update });
  }
}

const listOf = (ids: string[]): RetargetList => ({
  stack: 'canary',
  origin: 'https://stack.example',
  tenantId: null,
  target: TARGET,
  agents: ids.map((id) => ({ id, from: SOURCE })),
});

function setup(ids: string[]) {
  const api = new Fleet(ids);
  const list = listOf(ids);
  const trail: TrailRecord[] = [];
  const options = {
    digestKey: KEY,
    sink: (record: TrailRecord) => {
      if (record.outcome === 'writing') api.events.push(`intent:${record.mode}:${record.id}`);
      trail.push(record);
    },
    sleep: async () => undefined,
  };
  const apply = (extra: Record<string, unknown> = {}) =>
    applyRetarget(list, api, { ...options, trail: trail.slice(), ...extra });
  return { api, list, trail, options, apply };
}

const applies = (trail: TrailRecord[], id: string) =>
  trail.filter((record) => record.mode === 'apply' && record.id === id);

/** Run 1 dies right after the PATCH for `victim` landed: its intent is on disk, no outcome. */
async function killedAfterPatch(ids: string[], victim: string) {
  const ctx = setup(ids);
  await planRetarget(ctx.list, ctx.api, ctx.options);
  const dying = {
    ...ctx.options,
    sink: (record: TrailRecord) => {
      if (record.mode === 'apply' && record.id === victim && record.outcome !== 'writing') {
        throw new Error('killed');
      }
      ctx.trail.push(record);
    },
  };
  await expect(
    applyRetarget(ctx.list, ctx.api, {
      ...dying,
      trail: ctx.trail.slice(),
      only: new Set([victim]),
    }),
  ).rejects.toThrow('killed');
  expect(ctx.api.agents[victim].model).toBe(TARGET.model);
  return ctx;
}

describe('an orphaned intent is reconciled even when later records come after it', () => {
  it('does not certify "already on target" after a run that halted before the agent', async () => {
    const { api, trail, apply, list, options } = await killedAfterPatch(
      ['agent_a', 'agent_b'],
      'agent_b',
    );
    /** An owner edits agent_b after the tool's write. */
    api.edit('agent_b', { tools: [] });
    /** Run 2: agent_a's write is refused, the run halts and agent_b is not attempted. */
    const real = api.updateAgent.bind(api);
    api.updateAgent = async () => {
      throw new RetargetGatewayError('rejected', 'http_403');
    };
    await apply();
    api.updateAgent = real;
    expect(last(applies(trail, 'agent_b'))?.outcome).toBe('not_attempted');

    const third = await apply({ only: new Set(['agent_b']) });
    const verified = await verifyRetarget(list, trail.slice(), api, options);

    const settled = last(applies(trail, 'agent_b')) as TrailRecord;
    expect(third.counts.skipped).toBeUndefined();
    expect(settled.outcome).toBe('failed');
    expect(settled.reasons).toEqual(
      expect.arrayContaining(['unresolved_intent', 'preserved_changed:tools', MANUAL_REVIEW]),
    );
    expect(verified.ok).toBe(false);
  });

  it('reconciles the intent after a run that could not read the agent, and can roll it back', async () => {
    const { api, trail, apply, list, options } = await killedAfterPatch(['agent_b'], 'agent_b');
    const realGet = api.getAgent.bind(api);
    api.getAgent = async () => {
      throw new RetargetGatewayError('transient', 'http_503');
    };
    await apply();
    api.getAgent = realGet;

    /** Even before the next apply, the rollback starts from the intent, not the read failure. */
    expect(rollbackSourceRecord(list, trail.slice(), 'agent_b', options)?.outcome).toBe('writing');
    const third = await apply();
    const verified = await verifyRetarget(list, trail.slice(), api, options);
    const source = rollbackSourceRecord(list, trail.slice(), 'agent_b', options) as TrailRecord;
    const rolledBack = await rollbackRetarget(list, source, api, options);

    expect(third.counts).toEqual({ migrated: 1 });
    expect(last(applies(trail, 'agent_b'))?.reasons).toContain('reconciled_intent');
    expect(verified.counts).toEqual({ verified: 1 });
    expect(rolledBack.outcome).toBe('rolled_back');
    expect(api.agents.agent_b.model).toBe(SOURCE.model);
  });
});

describe("the tool's own late PATCH is never recorded as a failure that wrote nothing", () => {
  it('marks a refused retry after an uncertain first attempt as unconfirmed', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    const real = api.updateAgent.bind(api);
    let attempt = 0;
    api.updateAgent = async (id, update, expected) => {
      attempt += 1;
      /** Lost by the client, still running on the server. */
      if (attempt === 1) throw new RetargetGatewayError('uncertain', 'network');
      /** The first attempt lands between the re-read and the retry; the retry gets 409. */
      if (attempt === 2) await real(id, update, expected);
      return real(id, update, expected);
    };

    await apply();
    api.updateAgent = real;
    const failure = last(applies(trail, 'agent_a')) as TrailRecord;
    const source = rollbackSourceRecord(list, trail.slice(), 'agent_a', options);
    const again = await apply();

    expect(api.agents.agent_a.model).toBe(TARGET.model);
    expect(failure.outcome).toBe('failed');
    expect(failure.reasons).toContain(WRITE_UNCONFIRMED);
    expect(source?.outcome).toBe('writing');
    expect(again.counts).toEqual({ migrated: 1 });
    expect(last(applies(trail, 'agent_a'))?.reasons).toContain('reconciled_intent');
  });

  it('marks a write applied without the precondition header as unconfirmed', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    /** The probe passes, but this write comes back without the header (a proxy dropped it). */
    api.updateAgent = async (id, update) => {
      api.edit(id, { ...update });
      throw new RetargetGatewayError('unprotected', 'precondition_not_applied');
    };

    const result = await apply();
    const failure = last(applies(trail, 'agent_a')) as TrailRecord;

    expect(result.halted).toBe(true);
    expect(failure.reasons).toEqual(
      expect.arrayContaining(['precondition_not_applied', WRITE_UNCONFIRMED]),
    );
    expect(rollbackSourceRecord(list, trail.slice(), 'agent_a', options)?.outcome).toBe('writing');
  });
});

describe('a server that does not confirm the precondition', () => {
  it('stops the run even when the re-read after the unprotected write fails', async () => {
    const ids = ['agent_a', 'agent_b', 'agent_c'];
    const { api, trail, apply, list, options } = setup(ids);
    await planRetarget(list, api, options);
    const realGet = api.getAgent.bind(api);
    let failReads = 0;
    api.getAgent = async (id) => {
      if (failReads > 0) {
        failReads -= 1;
        throw new RetargetGatewayError('transient', 'http_503');
      }
      return realGet(id);
    };
    let patches = 0;
    api.updateAgent = async (id, update) => {
      patches += 1;
      api.edit(id, { ...update });
      failReads = 3;
      throw new RetargetGatewayError('unprotected', 'precondition_not_applied');
    };

    const result = await apply({ maxFailures: 5 });

    expect(patches).toBe(1);
    expect(result.halted).toBe(true);
    expect(applies(trail, 'agent_b').map((r) => r.outcome)).toEqual(['not_attempted']);
    expect(applies(trail, 'agent_c').map((r) => r.outcome)).toEqual(['not_attempted']);
  });

  it('is found by a read before any PATCH or intent, and nothing is written', async () => {
    const ids = ['agent_a', 'agent_b'];
    const { api, trail, apply, list, options } = setup(ids);
    await planRetarget(list, api, options);
    api.legacy = true;

    const result = await apply({ maxFailures: 5 });

    const first = last(applies(trail, 'agent_a')) as TrailRecord;
    expect(api.writes).toEqual([]);
    expect(api.events).toEqual(['probe:agent_a']);
    expect(result.halted).toBe(true);
    expect(applies(trail, 'agent_a').map((r) => r.outcome)).toEqual(['failed']);
    expect(first.reasons).toEqual(['probe_failed:precondition_unsupported']);
    expect(applies(trail, 'agent_b').map((r) => r.outcome)).toEqual(['not_attempted']);
    expect(api.agents.agent_a.model).toBe(SOURCE.model);
  });

  it('probes once per run, then writes every agent with its own precondition', async () => {
    const ids = ['agent_a', 'agent_b'];
    const { api, apply, list, options } = setup(ids);
    await planRetarget(list, api, options);

    const result = await apply();

    expect(result).toEqual({ counts: { migrated: 2 }, ok: true, halted: false });
    expect(api.events).toEqual([
      'probe:agent_a',
      'intent:apply:agent_a',
      'patch:agent_a',
      'intent:apply:agent_b',
      'patch:agent_b',
    ]);
  });

  it('checks the server again before a rollback, and writes nothing on one without it', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    await apply();
    const migrated = trail.find((r) => r.outcome === 'migrated') as TrailRecord;
    api.legacy = true;
    api.events.length = 0;

    const rollback = await rollbackRetarget(list, migrated, api, options);

    expect(rollback.outcome).toBe('blocked');
    expect(rollback.reasons).toEqual(['probe_failed:precondition_unsupported']);
    expect(api.events).toEqual(['probe:agent_a']);
    expect(api.agents.agent_a.model).toBe(TARGET.model);
    /** Nothing was written, so the migration is still the rollback's source. */
    expect(rollbackSourceRecord(list, trail.slice(), 'agent_a', options)?.outcome).toBe('migrated');
  });

  it('keeps an earlier intent pending when the probe of a later run fails', async () => {
    const { api, trail, apply, list, options } = setup(['agent_b']);
    await planRetarget(list, api, options);
    const real = api.updateAgent.bind(api);
    let held: (() => Promise<void>) | null = null;
    /** Run 1: both attempts time out; the first one is still queued on the server. */
    api.updateAgent = async (id, update, expected) => {
      held ??= () => real(id, update, expected);
      throw new RetargetGatewayError('uncertain', 'timeout');
    };
    await apply();
    api.updateAgent = real;
    /** Run 2 stops at the probe; then the queued PATCH lands and an owner edits after it. */
    const realProbe = api.checkPreconditionSupport.bind(api);
    api.checkPreconditionSupport = async () => {
      throw new RetargetGatewayError('rejected', 'http_403');
    };
    await apply();
    api.checkPreconditionSupport = realProbe;
    await (held as unknown as () => Promise<void>)();
    api.edit('agent_b', { tools: [] });
    /** The probe failure wrote nothing: the intent is still where a rollback starts. */
    const source = rollbackSourceRecord(list, trail.slice(), 'agent_b', options);

    const third = await apply();
    const verified = await verifyRetarget(list, trail.slice(), api, options);

    const settled = last(applies(trail, 'agent_b')) as TrailRecord;
    expect(third.counts.skipped).toBeUndefined();
    expect(settled.reasons).toEqual(
      expect.arrayContaining(['unresolved_intent', 'preserved_changed:tools', MANUAL_REVIEW]),
    );
    expect(verified.ok).toBe(false);
    expect(source?.outcome).toBe('writing');
  });
});

describe('a clean rollback settles the apply it undid', () => {
  it('does not ask for a review of the change the tool itself undid', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    const real = api.updateAgent.bind(api);
    let attempt = 0;
    /** The late first attempt leaves the apply unconfirmed, with the agent on the target. */
    api.updateAgent = async (id, update, expected) => {
      attempt += 1;
      if (attempt === 1) throw new RetargetGatewayError('uncertain', 'network');
      if (attempt === 2) await real(id, update, expected);
      return real(id, update, expected);
    };
    await apply();
    api.updateAgent = real;
    const source = rollbackSourceRecord(list, trail.slice(), 'agent_a', options) as TrailRecord;
    const rolledBack = await rollbackRetarget(list, source, api, options);

    await planRetarget(list, api, options);
    const again = await apply();

    expect(source.outcome).toBe('writing');
    expect(rolledBack.outcome).toBe('rolled_back');
    expect(again).toEqual({ counts: { migrated: 1 }, ok: true, halted: false });
    expect(last(applies(trail, 'agent_a'))?.reasons).toEqual([]);
  });
});

describe('the CLI rollback records its intent before its PATCH', () => {
  it('leaves a rollback intent when it dies after the PATCH landed', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    await apply();
    const migrated = trail.find((r) => r.outcome === 'migrated') as TrailRecord;
    const dying = {
      ...options,
      sink: (record: TrailRecord) => {
        if (record.mode === 'rollback' && record.outcome !== 'writing') throw new Error('killed');
        trail.push(record);
      },
    };

    await expect(rollbackRetarget(list, migrated, api, dying)).rejects.toThrow('killed');
    const verified = await verifyRetarget(list, trail.slice(), api, options);

    const rollbacks = trail.filter((r) => r.mode === 'rollback');
    expect(api.agents.agent_a.model).toBe(SOURCE.model);
    expect(rollbacks.map((r) => r.outcome)).toEqual(['writing']);
    expect(rollbacks[0].before).toEqual(migrated.before);
    expect(last(trail)?.reasons).toEqual(['unresolved_intent']);
    expect(verified.ok).toBe(false);
  });
});
