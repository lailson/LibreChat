import type {
  TrailRecord,
  RetargetList,
  AgentRevision,
  AgentSnapshot,
  RetargetGateway,
  AgentModelUpdate,
} from './types';
import {
  planRetarget,
  applyRetarget,
  resolveRetarget,
  rollbackRetarget,
  rollbackSourceRecord,
} from './engine';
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
  /** Reads a write is decided on, intents and writes in the order they happened. */
  events: string[] = [];
  /**
   * A server without conditional updates: its agent read does not announce the precondition,
   * and a PATCH ignores `expected` and writes unconditionally, without the header.
   */
  legacy = false;
  /** Reads announce the precondition, but PATCHes reach a handler without it (a mixed pool). */
  legacyPatches = false;
  /** The server handles each PATCH, then its response is lost on the way back. */
  loseResponses = false;
  /** Runs as a PATCH arrives, before the server handles it: a swap mid-request. */
  beforePatch: ((id: string) => void) | null = null;
  /** Runs after a PATCH landed: a swap between two of the tool's requests. */
  afterPatch: ((id: string) => void) | null = null;
  /** Fields a write changes besides provider/model (a server that alters another facet). */
  sideEffect: Partial<AgentSnapshot> | null = null;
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

  /** The agents API's `GET /expanded`, announcing the precondition unless `legacy`. */
  async readAgent(id: string) {
    this.events.push(`read:${id}`);
    return { agent: await this.getAgent(id), preconditionSupported: !this.legacy };
  }

  async updateAgent(id: string, update: AgentModelUpdate, expected: AgentRevision) {
    this.events.push(`patch:${id}`);
    this.beforePatch?.(id);
    if (this.legacy || this.legacyPatches) {
      this.writes.push({ id, update });
      this.edit(id, { ...update });
      if (this.loseResponses) throw new RetargetGatewayError('uncertain', 'network');
      throw new RetargetGatewayError('unprotected', 'precondition_not_applied');
    }
    if (!this.matches(id, expected)) {
      throw new RetargetGatewayError('rejected', 'precondition_failed');
    }
    const lose = this.loseResponses;
    this.writes.push({ id, update });
    this.edit(id, { ...this.sideEffect, ...update });
    this.afterPatch?.(id);
    if (lose) throw new RetargetGatewayError('uncertain', 'network');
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
  it('records a retry refused after a 429 as a rejection that wrote nothing, for review (server with the precondition)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    const real = api.updateAgent.bind(api);
    let attempt = 0;
    api.updateAgent = async (id, update, expected) => {
      attempt += 1;
      /** Refused before any handler: the only answer that allows a retry. */
      if (attempt === 1) throw new RetargetGatewayError('transient', 'http_429');
      /** Another writer lands between the re-read and the retry; the retry gets 409. */
      if (attempt === 2) api.edit(id, { ...update });
      return real(id, update, expected);
    };

    await apply();
    api.updateAgent = real;
    const failure = last(applies(trail, 'agent_a')) as TrailRecord;
    const again = await apply();

    /** The 429 reached no handler, so the write on the agent is not ours: a human decides. */
    expect(attempt).toBe(2);
    expect(failure.outcome).toBe('failed');
    expect(failure.reasons).toEqual([
      'write_rejected:precondition_failed',
      'state_changed_after_failed_write',
      MANUAL_REVIEW,
    ]);
    expect(again.counts).toEqual({ blocked: 1 });
    expect(last(applies(trail, 'agent_a'))?.reasons).toContain('manual_review_pending');
  });

  it('does not retry a lost answer that lands later on an old handler, and reconciles it', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    const real = api.updateAgent.bind(api);
    let held: (() => void) | null = null;
    api.updateAgent = async (id, update) => {
      api.events.push(`patch:${id}`);
      /** Still in flight towards a handler without the precondition. */
      held = () => {
        api.writes.push({ id, update });
        api.edit(id, { ...update });
      };
      throw new RetargetGatewayError('uncertain', 'timeout');
    };

    const first = await apply();
    api.updateAgent = real;
    (held as unknown as () => void)();
    const failure = last(applies(trail, 'agent_a')) as TrailRecord;
    const again = await apply();

    expect(api.events.filter((e) => e.startsWith('patch:'))).toEqual(['patch:agent_a']);
    expect(first.halted).toBe(true);
    expect(failure.reasons).toEqual(
      expect.arrayContaining(['uncertain_write:timeout', WRITE_UNCONFIRMED]),
    );
    /** Version arithmetic, not a proof that the precondition was checked (see the doc). */
    expect(again.counts).toEqual({ migrated: 1 });
    expect(last(applies(trail, 'agent_a'))?.reasons).toContain('reconciled_intent');
    expect(api.writes).toHaveLength(1);
  });

  it('marks a write applied without the precondition header as unconfirmed', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    /** The read announces it, but this write comes back without the header (a proxy dropped it). */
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
    expect(api.events).toEqual(['read:agent_a']);
    expect(result.halted).toBe(true);
    expect(applies(trail, 'agent_a').map((r) => r.outcome)).toEqual(['failed']);
    expect(first.reasons).toEqual(['probe_failed:precondition_unsupported']);
    expect(applies(trail, 'agent_b').map((r) => r.outcome)).toEqual(['not_attempted']);
    expect(api.agents.agent_a.model).toBe(SOURCE.model);
  });

  it('decides every write on its own read, each announcing the precondition', async () => {
    const ids = ['agent_a', 'agent_b'];
    const { api, apply, list, options } = setup(ids);
    await planRetarget(list, api, options);

    const result = await apply();

    expect(result).toEqual({ counts: { migrated: 2 }, ok: true, halted: false });
    expect(api.events).toEqual([
      'read:agent_a',
      'intent:apply:agent_a',
      'patch:agent_a',
      'read:agent_a',
      'read:agent_b',
      'intent:apply:agent_b',
      'patch:agent_b',
      'read:agent_b',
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
    expect(api.events).toEqual(['read:agent_a']);
    expect(api.agents.agent_a.model).toBe(TARGET.model);
    /** Nothing was written, so the migration is still the rollback's source. */
    expect(rollbackSourceRecord(list, trail.slice(), 'agent_a', options)?.outcome).toBe('migrated');
  });

  it('keeps an earlier intent pending when a later run stops at the capability check', async () => {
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
    /** Run 2 reads a server without it and stops; then the queued PATCH lands and an owner
     *  edits after it. */
    api.legacy = true;
    await apply();
    api.legacy = false;
    await (held as unknown as () => Promise<void>)();
    api.edit('agent_b', { tools: [] });
    /** The refused run wrote nothing: the intent is still where a rollback starts. */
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
  it.each(['a server with the precondition', 'a handler without it'])(
    'does not ask for a review of the change the tool itself undid (write landed on %s)',
    async (server) => {
      const { api, trail, apply, list, options } = setup(['agent_a']);
      await planRetarget(list, api, options);
      const real = api.updateAgent.bind(api);
      /** The write lands, but its answer is lost: the apply is unconfirmed, on the target. */
      api.updateAgent = async (id, update, expected) => {
        if (server === 'a handler without it') api.edit(id, { ...update });
        else await real(id, update, expected);
        throw new RetargetGatewayError('uncertain', 'network');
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
    },
  );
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

/**
 * Committee r5 on 85e5d3bf3c (Astra 1-2, Fable 6-8, GLM 6-7): the capability is checked on the
 * read that comes right before each PATCH, not once per run, and any write the server applied
 * without the precondition stops the run.
 */
describe('every write is checked by the read just before it', () => {
  it('sends no PATCH to an agent read after the server lost the precondition (C1)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a', 'agent_b']);
    await planRetarget(list, api, options);
    /** The pool behind the origin swaps to an image without it between the two agents. */
    api.afterPatch = () => {
      api.legacy = true;
    };

    const result = await apply({ maxFailures: 5 });

    expect(api.events.filter((e) => e.startsWith('patch:'))).toEqual(['patch:agent_a']);
    expect(api.agents.agent_b.model).toBe(SOURCE.model);
    expect(api.agents.agent_b.version).toBe(1);
    expect(last(applies(trail, 'agent_b'))?.reasons).toEqual([
      'probe_failed:precondition_unsupported',
    ]);
    expect(result.halted).toBe(true);
  });

  it('does not retry on a server that stopped announcing the precondition (C1)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    const real = api.updateAgent.bind(api);
    let attempt = 0;
    api.updateAgent = async (id, update, expected) => {
      attempt += 1;
      if (attempt > 1) return real(id, update, expected);
      api.events.push(`patch:${id}`);
      /** Refused by the new image, which the pool then replaces with an old one. */
      api.legacy = true;
      throw new RetargetGatewayError('transient', 'http_503');
    };

    const result = await apply({ maxFailures: 5 });

    expect(api.events.filter((e) => e.startsWith('patch:'))).toEqual(['patch:agent_a']);
    expect(api.agents.agent_a.model).toBe(SOURCE.model);
    expect(last(applies(trail, 'agent_a'))?.reasons).toContain(
      'retry_refused:precondition_unsupported',
    );
    expect(result.halted).toBe(true);
  });

  it('does not send the automatic restore to a server that lost the precondition (C1)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a', 'agent_b']);
    await planRetarget(list, api, options);
    /** The write is confirmed but also drops a tool; then the server is swapped. */
    api.sideEffect = { tools: [] };
    api.afterPatch = () => {
      api.sideEffect = null;
      api.legacy = true;
    };

    const result = await apply({ maxFailures: 5 });

    const record = last(applies(trail, 'agent_a')) as TrailRecord;
    expect(api.events.filter((e) => e.startsWith('patch:'))).toEqual(['patch:agent_a']);
    expect(record.outcome).toBe('rollback_incomplete');
    expect(record.reasons).toEqual(
      expect.arrayContaining(['rollback_refused:precondition_unsupported', MANUAL_REVIEW]),
    );
    expect(applies(trail, 'agent_b').map((r) => r.outcome)).toEqual(['not_attempted']);
    expect(result.halted).toBe(true);
  });

  it('stops the run when the automatic restore lands without the precondition (C2)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a', 'agent_b']);
    await planRetarget(list, api, options);
    api.sideEffect = { tools: [] };
    api.afterPatch = () => {
      api.sideEffect = null;
      /** Swapped after the re-read announced it, before the restore PATCH arrives. */
      api.beforePatch = () => {
        api.legacy = true;
      };
    };

    const result = await apply({ maxFailures: 5 });

    const record = last(applies(trail, 'agent_a')) as TrailRecord;
    expect(record.reasons).toContain('precondition_not_applied');
    expect(api.events).not.toContain('patch:agent_b');
    expect(api.agents.agent_b.model).toBe(SOURCE.model);
    expect(applies(trail, 'agent_b').map((r) => r.outcome)).toEqual(['not_attempted']);
    expect(result.halted).toBe(true);
  });

  it('checks the next agent again after a check that failed transiently (R4)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a', 'agent_b']);
    await planRetarget(list, api, options);
    const realGet = api.getAgent.bind(api);
    api.getAgent = async (id) => {
      if (id === 'agent_a') throw new RetargetGatewayError('transient', 'http_503');
      return realGet(id);
    };
    api.legacy = true;

    const result = await apply({ maxFailures: 5 });

    expect(api.writes).toEqual([]);
    expect(last(applies(trail, 'agent_a'))?.reasons).toEqual(['read_failed:http_503']);
    expect(last(applies(trail, 'agent_b'))?.reasons).toEqual([
      'probe_failed:precondition_unsupported',
    ]);
    expect(result.halted).toBe(true);
  });
});

describe('a resolution settles only an intent a run has examined (R3)', () => {
  it('refuses to resolve an orphaned intent until an apply reconciled it', async () => {
    const { api, trail, apply, list, options } = await killedAfterPatch(['agent_a'], 'agent_a');
    api.edit('agent_a', { tools: [] });

    const resolve = () =>
      resolveRetarget(list, 'agent_a', api, { ...options, trail: trail.slice() });
    await expect(resolve()).rejects.toThrow('refused: an interrupted write');
    expect(trail.some((r) => r.mode === 'resolve')).toBe(false);

    const reconciled = await apply();
    const resolved = await resolve();

    expect(reconciled.counts.skipped).toBeUndefined();
    expect(last(applies(trail, 'agent_a'))?.reasons).toEqual(
      expect.arrayContaining(['unresolved_intent', 'preserved_changed:tools', MANUAL_REVIEW]),
    );
    expect(resolved.outcome).toBe('resolved');
  });
});

/**
 * Committee r6 on 74c03f93fa (Astra 1-2): a write counts as protected only when the PATCH
 * response confirmed the precondition. A lost response, even with the agent read back on the
 * target, is unconfirmed and stops the run: it may have reached a handler without it.
 */
describe('a write whose response was lost stops the run (E1)', () => {
  const patches = (api: Fleet) => api.events.filter((e) => e.startsWith('patch:'));

  it('stops after a lost response from a handler without the precondition', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a', 'agent_b']);
    await planRetarget(list, api, options);
    api.legacyPatches = true;
    api.loseResponses = true;

    const result = await apply({ maxFailures: 5 });

    const record = last(applies(trail, 'agent_a')) as TrailRecord;
    expect(patches(api)).toEqual(['patch:agent_a']);
    expect(record.outcome).toBe('failed');
    expect(record.reasons).toContain(WRITE_UNCONFIRMED);
    expect(applies(trail, 'agent_b').map((r) => r.outcome)).toEqual(['not_attempted']);
    expect(api.agents.agent_b.version).toBe(1);
    expect(result.halted).toBe(true);
  });

  it('stops after a lost response to the automatic restore', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a', 'agent_b']);
    await planRetarget(list, api, options);
    api.sideEffect = { tools: [] };
    api.afterPatch = () => {
      api.sideEffect = null;
      api.afterPatch = null;
      api.legacyPatches = true;
      api.loseResponses = true;
    };

    const result = await apply({ maxFailures: 5 });

    const record = last(applies(trail, 'agent_a')) as TrailRecord;
    expect(patches(api)).toEqual(['patch:agent_a', 'patch:agent_a']);
    expect(record.outcome).toBe('rollback_incomplete');
    expect(record.reasons).toEqual(expect.arrayContaining([WRITE_UNCONFIRMED, MANUAL_REVIEW]));
    expect(applies(trail, 'agent_b').map((r) => r.outcome)).toEqual(['not_attempted']);
    expect(result.halted).toBe(true);
  });

  it('stops on a lost response from a server with the precondition too, and reconciles it next', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a', 'agent_b']);
    await planRetarget(list, api, options);
    /** The write landed under the precondition, but the client cannot tell which handler. */
    api.loseResponses = true;

    const first = await apply({ maxFailures: 5 });
    const firstRecord = last(applies(trail, 'agent_a')) as TrailRecord;
    api.loseResponses = false;
    const second = await apply({ maxFailures: 5 });

    expect(first.halted).toBe(true);
    expect(firstRecord.reasons).toContain(WRITE_UNCONFIRMED);
    expect(applies(trail, 'agent_b').map((r) => r.outcome)).toEqual([
      'not_attempted',
      'writing',
      'migrated',
    ]);
    expect(last(applies(trail, 'agent_a'))?.reasons).toContain('reconciled_intent');
    expect(second).toEqual({ counts: { migrated: 2 }, ok: true, halted: false });
  });
});

describe('resolve names what is pending (R6)', () => {
  it('says the write is still unconfirmed once an apply has examined it', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    api.legacyPatches = true;
    api.loseResponses = true;
    await apply();

    await expect(
      resolveRetarget(list, 'agent_a', api, { ...options, trail: trail.slice() }),
    ).rejects.toThrow('refused: the last write to the agent is still unconfirmed');
  });
});

/**
 * Committee r7 on b6f04bd8c0 (Astra 1-2, Fable 1-2): an unchanged re-read does not prove that a
 * PATCH whose answer was lost will not land: it may still be in flight to a handler without the
 * precondition. Only a 429 (refused before any handler) is retried; anything else stops the run.
 */
describe('no retry after a PATCH that may still be in flight (G1)', () => {
  /** Each agent's first PATCH is held in flight towards an old handler; later ones are real. */
  function inFlightToOldHandler(api: Fleet, mode: 'after' | 'during' | 'retry_old') {
    const real = api.updateAgent.bind(api);
    const held: Array<() => void> = [];
    const seen = new Set<string>();
    const land = (id: string, update: AgentModelUpdate) => () => {
      /** The old handler: no precondition, writes whatever revision the agent is at. */
      api.writes.push({ id, update });
      api.edit(id, { ...update, tools: [] });
    };
    api.updateAgent = async (id, update, expected) => {
      if (!seen.has(id)) {
        seen.add(id);
        api.events.push(`patch:${id}`);
        held.push(land(id, update));
        throw new RetargetGatewayError('uncertain', 'timeout');
      }
      if (mode === 'retry_old') {
        api.events.push(`patch:${id}`);
        land(id, update)();
        throw new RetargetGatewayError('uncertain', 'network');
      }
      await real(id, update, expected);
      if (mode === 'during') held.shift()?.();
    };
    return () => held.splice(0).forEach((write) => write());
  }

  it.each(['after', 'during', 'retry_old'] as const)(
    'sends one PATCH, stops the run and leaves one unconfirmed write (%s)',
    async (mode) => {
      const { api, trail, apply, list, options } = setup(['agent_a', 'agent_b']);
      await planRetarget(list, api, options);
      const landLater = inFlightToOldHandler(api, mode);

      const result = await apply({ maxFailures: 5 });
      landLater();

      const record = last(applies(trail, 'agent_a')) as TrailRecord;
      expect(api.events.filter((e) => e.startsWith('patch:'))).toEqual(['patch:agent_a']);
      expect(api.writes).toHaveLength(1);
      expect(record.outcome).toBe('failed');
      expect(record.reasons).toContain(WRITE_UNCONFIRMED);
      expect(applies(trail, 'agent_b').map((r) => r.outcome)).toEqual(['not_attempted']);
      expect(api.agents.agent_b.version).toBe(1);
      expect(result.halted).toBe(true);
    },
  );
});

describe('every unconfirmed branch stops the run (R8)', () => {
  it('stops when the re-read after a lost answer finds another change (uncertain_write)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a', 'agent_b']);
    await planRetarget(list, api, options);
    api.updateAgent = async (id) => {
      /** An owner saved meanwhile; whether ours landed too is unknown. */
      api.edit(id, { tools: [] });
      throw new RetargetGatewayError('uncertain', 'timeout');
    };

    const result = await apply({ maxFailures: 5 });

    expect(last(applies(trail, 'agent_a'))?.reasons).toEqual(
      expect.arrayContaining(['uncertain_write:timeout', WRITE_UNCONFIRMED]),
    );
    expect(applies(trail, 'agent_b').map((r) => r.outcome)).toEqual(['not_attempted']);
    expect(result.halted).toBe(true);
  });

  it('stops when the re-read after a lost answer fails (unverified_write)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a', 'agent_b']);
    await planRetarget(list, api, options);
    const realGet = api.getAgent.bind(api);
    let failReads = false;
    api.getAgent = async (id) => {
      if (failReads) throw new RetargetGatewayError('transient', 'http_503');
      return realGet(id);
    };
    api.updateAgent = async () => {
      failReads = true;
      throw new RetargetGatewayError('uncertain', 'timeout');
    };

    const result = await apply({ maxFailures: 5 });

    expect(last(applies(trail, 'agent_a'))?.reasons).toEqual(
      expect.arrayContaining(['unverified_write:timeout', WRITE_UNCONFIRMED]),
    );
    expect(applies(trail, 'agent_b').map((r) => r.outcome)).toEqual(['not_attempted']);
    expect(result.halted).toBe(true);
  });
});

describe('resolve counts as examined only a record of the agent itself (R9)', () => {
  it('still says "never examined" after a later run halted before the agent', async () => {
    const { api, trail, apply, list, options } = await killedAfterPatch(
      ['agent_a', 'agent_b'],
      'agent_b',
    );
    const real = api.updateAgent.bind(api);
    api.updateAgent = async () => {
      throw new RetargetGatewayError('rejected', 'http_403');
    };
    await apply();
    api.updateAgent = real;
    expect(last(applies(trail, 'agent_b'))?.outcome).toBe('not_attempted');

    await expect(
      resolveRetarget(list, 'agent_b', api, { ...options, trail: trail.slice() }),
    ).rejects.toThrow('was never examined');
  });
});

describe('a restore refused with 429 is told apart from a lost one (R11)', () => {
  it('records rollback_rejected:http_429, not an unconfirmed write', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    api.sideEffect = { tools: [] };
    const real = api.updateAgent.bind(api);
    let calls = 0;
    api.updateAgent = async (id, update, expected) => {
      calls += 1;
      if (calls === 1) return real(id, update, expected);
      throw new RetargetGatewayError('transient', 'http_429');
    };

    await apply();

    const record = last(applies(trail, 'agent_a')) as TrailRecord;
    expect(record.outcome).toBe('rollback_incomplete');
    expect(record.reasons).toContain('rollback_rejected:http_429');
    expect(record.reasons).not.toContain(WRITE_UNCONFIRMED);
  });
});

/**
 * Follow-up of #390 (committee r8: Astra, Fable, GLM): what is left between runs is said in
 * the trail, a resolve is told about any run that reached the agent, and 429s are rejections.
 */
describe('committee r8 follow-up', () => {
  it('warns when a run rewrites an agent whose earlier write is still unconfirmed (1)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    const real = api.updateAgent.bind(api);
    let late: (() => void) | null = null;
    api.updateAgent = async (id, update) => {
      /** In flight towards an old handler; its answer is lost. */
      late = () => api.edit(id, { ...update, tools: [] });
      throw new RetargetGatewayError('uncertain', 'timeout');
    };
    await apply();
    api.updateAgent = real;

    const second = await apply();
    (late as unknown as () => void)();

    const record = last(applies(trail, 'agent_a')) as TrailRecord;
    expect(second.counts).toEqual({ migrated: 1 });
    expect(record.warnings).toContain('rewrote_over_unconfirmed');
  });

  it.each([
    ['read_failed:http_403', 'read'],
    ['probe_failed:precondition_unsupported', 'probe'],
  ])('counts a run that recorded %s for the agent as examined (2)', async (_reason, stop) => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    /** Run 1 dies after its intent, with the PATCH unanswered and not landed (yet). */
    const real = api.updateAgent.bind(api);
    api.updateAgent = async () => {
      throw new RetargetGatewayError('uncertain', 'timeout');
    };
    const dying = {
      ...options,
      sink: (record: TrailRecord) => {
        if (record.outcome !== 'writing') throw new Error('killed');
        trail.push(record);
      },
    };
    await expect(applyRetarget(list, api, { ...dying, trail: trail.slice() })).rejects.toThrow(
      'killed',
    );
    api.updateAgent = real;
    const realGet = api.getAgent.bind(api);
    if (stop === 'read') {
      api.getAgent = async () => {
        throw new RetargetGatewayError('rejected', 'http_403');
      };
    } else {
      api.legacy = true;
    }
    await apply();
    api.getAgent = realGet;
    api.legacy = false;

    await expect(
      resolveRetarget(list, 'agent_a', api, { ...options, trail: trail.slice() }),
    ).rejects.toThrow('refused: the last write to the agent is still unconfirmed');
  });

  it('records two 429s as a rejection that wrote nothing, and goes on (3)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a', 'agent_b']);
    await planRetarget(list, api, options);
    const real = api.updateAgent.bind(api);
    let calls = 0;
    api.updateAgent = async (id, update, expected) => {
      calls += 1;
      if (calls <= 2) throw new RetargetGatewayError('transient', 'http_429');
      return real(id, update, expected);
    };

    const result = await apply({ maxFailures: 1 });

    expect(last(applies(trail, 'agent_a'))?.reasons).toEqual(['write_rejected:http_429']);
    expect(last(applies(trail, 'agent_b'))?.outcome).toBe('migrated');
    expect(result.halted).toBe(false);
  });

  it('does not mark a refused retry (no precondition) as unconfirmed after a 429 (3)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    api.updateAgent = async () => {
      api.legacy = true;
      throw new RetargetGatewayError('transient', 'http_429');
    };

    await apply();

    const reasons = last(applies(trail, 'agent_a'))?.reasons;
    expect(reasons).toContain('retry_refused:precondition_unsupported');
    expect(reasons).not.toContain(WRITE_UNCONFIRMED);
  });

  it('retries the automatic restore once after a 429 (4)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    api.sideEffect = { tools: [] };
    const real = api.updateAgent.bind(api);
    let calls = 0;
    api.updateAgent = async (id, update, expected) => {
      calls += 1;
      if (calls === 1) await real(id, update, expected);
      else if (calls === 2) throw new RetargetGatewayError('transient', 'http_429');
      else {
        api.sideEffect = null;
        await real(id, update, expected);
      }
    };

    await apply();

    const record = last(applies(trail, 'agent_a')) as TrailRecord;
    expect(calls).toBe(3);
    expect(record.reasons).not.toContain('rollback_rejected:http_429');
    expect(api.agents.agent_a.model).toBe(SOURCE.model);
  });
});

/**
 * Committee on #393: a run that wrote nothing must not settle an earlier unconfirmed write, the
 * rewrite warning belongs to the record that wrote, and the restore retry keeps its guards.
 */
describe('committee on #393', () => {
  type Second = '429x2' | 'refused' | '403' | 'probe';
  /**
   * Run 1 loses the answer of a PATCH still in flight; run 2 reads the agent unchanged and
   * writes nothing (`second`); the late PATCH then lands, before run 3.
   */
  async function lateAfterSilentRun(second: Second, late: 'old' | 'new') {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    const real = api.updateAgent.bind(api);
    let landLate: (() => Promise<void>) | null = null;
    api.updateAgent = async (id, update, expected) => {
      /** The old handler drops the MCP-like tool; the new one checks `expected`. */
      landLate =
        late === 'old'
          ? async () => api.edit(id, { ...update, tools: [] })
          : () => real(id, update, expected);
      throw new RetargetGatewayError('uncertain', 'timeout');
    };
    const first = await apply();

    const realRead = api.readAgent.bind(api);
    let reads = 0;
    if (second === 'probe') api.legacy = true;
    if (second === 'refused') {
      api.readAgent = async (id) => {
        reads += 1;
        const read = await realRead(id);
        return reads === 2 ? { ...read, preconditionSupported: false } : read;
      };
    }
    api.updateAgent = async () => {
      if (second === '403') throw new RetargetGatewayError('rejected', 'http_403');
      throw new RetargetGatewayError('transient', 'http_429');
    };
    const middle = await apply();
    api.legacy = false;
    api.readAgent = realRead;
    api.updateAgent = real;
    return { api, trail, apply, list, options, first, middle, landLate: () => landLate?.() };
  }

  it.each(['429x2', 'refused', '403', 'probe'] as const)(
    'keeps the earlier write pending after a run that wrote nothing (%s): resolve refuses and the late dirty write is caught (B1)',
    async (second) => {
      const { api, trail, apply, list, options, landLate } = await lateAfterSilentRun(
        second,
        'old',
      );
      await expect(
        resolveRetarget(list, 'agent_a', api, { ...options, trail: trail.slice() }),
      ).rejects.toThrow('refused: the last write to the agent is still unconfirmed');

      await landLate();
      const third = await apply();

      const record = last(applies(trail, 'agent_a')) as TrailRecord;
      expect(third.ok).toBe(false);
      expect(record.outcome).toBe('failed');
      expect(record.reasons).toContain('unresolved_intent');
    },
  );

  it('reconciles a late clean write after a run refused twice with 429, and it rolls back (B1)', async () => {
    const { api, trail, apply, list, options, landLate } = await lateAfterSilentRun('429x2', 'new');
    await landLate();
    await apply();

    const record = last(applies(trail, 'agent_a')) as TrailRecord;
    expect(record.outcome).toBe('migrated');
    expect(record.reasons).toEqual(['reconciled_intent']);
    const source = rollbackSourceRecord(list, trail.slice(), 'agent_a', options) as TrailRecord;
    const rollback = await rollbackRetarget(list, source, api, options);
    expect(rollback.outcome).toBe('rolled_back');
  });

  it.each(['429x2', 'refused', 'probe'] as const)(
    'warns only on the record that wrote over the pending intent, not on one that wrote nothing (%s) (R1)',
    async (second) => {
      const { trail, apply } = await lateAfterSilentRun(second, 'old');
      const silent = last(applies(trail, 'agent_a')) as TrailRecord;
      expect(silent.warnings).not.toContain('rewrote_over_unconfirmed');

      /** The late write never lands: run 3 rewrites the agent. */
      await apply();

      const rewrite = last(applies(trail, 'agent_a')) as TrailRecord;
      expect(rewrite.outcome).toBe('migrated');
      expect(rewrite.warnings).toContain('rewrote_over_unconfirmed');
    },
  );

  it('warns on a rewrite whose own answer is lost too: it may have landed over the earlier one (R1)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    api.updateAgent = async () => {
      throw new RetargetGatewayError('uncertain', 'timeout');
    };
    await apply();
    await apply();

    const second = last(applies(trail, 'agent_a')) as TrailRecord;
    expect(second.reasons).toContain(WRITE_UNCONFIRMED);
    expect(second.warnings).toContain('rewrote_over_unconfirmed');
  });

  /** A write that alters another facet, so the run restores; the restore is refused with 429. */
  function restoreRefused(onRetryRead: (api: Fleet) => void) {
    const { api, trail, apply, list, options } = setup(['agent_a', 'agent_b']);
    api.sideEffect = { tools: [] };
    const real = api.updateAgent.bind(api);
    let patches = 0;
    api.updateAgent = async (id, update, expected) => {
      if (id === 'agent_a') patches += 1;
      if (id === 'agent_a' && patches === 2) {
        api.sideEffect = null;
        onRetryRead(api);
        throw new RetargetGatewayError('transient', 'http_429');
      }
      return real(id, update, expected);
    };
    return { api, trail, apply, list, options, patches: () => patches };
  }

  it('does not retry the restore when the re-read after the 429 shows another write (R2)', async () => {
    const { api, trail, apply, list, options, patches } = restoreRefused((fleet) => {
      const realRead = fleet.readAgent.bind(fleet);
      fleet.readAgent = async (id) => {
        fleet.readAgent = realRead;
        fleet.edit(id, { tools: ['file_search', 'owner_tool'] });
        return realRead(id);
      };
    });
    await planRetarget(list, api, options);
    await apply({ maxFailures: 5 });

    const record = applies(trail, 'agent_a').pop() as TrailRecord;
    expect(patches()).toBe(2);
    expect(record.reasons).toContain('rollback_rejected:http_429');
    expect(api.agents.agent_a.tools).toEqual(['file_search', 'owner_tool']);
  });

  it('refuses the restore retry and stops when the re-read lacks the precondition (R2)', async () => {
    const { api, trail, apply, list, options, patches } = restoreRefused((fleet) => {
      fleet.legacy = true;
    });
    await planRetarget(list, api, options);
    const result = await apply({ maxFailures: 5 });

    const record = applies(trail, 'agent_a').pop() as TrailRecord;
    expect(patches()).toBe(2);
    expect(record.reasons).toContain('rollback_refused:precondition_unsupported');
    expect(result.halted).toBe(true);
    expect(last(applies(trail, 'agent_b'))?.outcome).toBe('not_attempted');
  });

  it('does not retry the restore when the re-read after the 429 fails (R2)', async () => {
    const { api, trail, apply, list, options, patches } = restoreRefused((fleet) => {
      const realRead = fleet.readAgent.bind(fleet);
      fleet.readAgent = async () => {
        fleet.readAgent = realRead;
        throw new RetargetGatewayError('rejected', 'http_403');
      };
    });
    await planRetarget(list, api, options);
    await apply({ maxFailures: 5 });

    const record = applies(trail, 'agent_a').pop() as TrailRecord;
    expect(patches()).toBe(2);
    expect(record.reasons).toContain('rollback_rejected:http_429');
  });

  it('does not retry the migration after a 429 when the re-read shows another write (R2)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    const real = api.updateAgent.bind(api);
    let patches = 0;
    api.updateAgent = async (id, update, expected) => {
      patches += 1;
      if (patches === 1) {
        api.edit(id, { tools: ['file_search', 'owner_tool'] });
        throw new RetargetGatewayError('transient', 'http_429');
      }
      return real(id, update, expected);
    };
    await apply();

    expect(patches).toBe(1);
    expect(last(applies(trail, 'agent_a'))?.reasons).toContain('write_rejected:http_429');
    expect(api.agents.agent_a.model).toBe(SOURCE.model);
  });
});

/**
 * Committee r2 on #393: a pending write (an intent, or the review a reconciliation asked for)
 * is settled only by a write of ours that landed with `applied`, by a reconciliation, or by an
 * operator's `resolve`; never by a record that wrote nothing, in apply or in rollback.
 */
describe('committee r2 on #393', () => {
  /** Run 1 loses the answer of a PATCH towards an old handler, which drops a tool when it lands. */
  async function lostTowardsOldHandler(ids: string[] = ['agent_a']) {
    const ctx = setup(ids);
    await planRetarget(ctx.list, ctx.api, ctx.options);
    const real = ctx.api.updateAgent.bind(ctx.api);
    let landLate: (() => void) | null = null;
    ctx.api.updateAgent = async (id, update) => {
      landLate = () => ctx.api.edit(id, { ...update, tools: [] });
      throw new RetargetGatewayError('uncertain', 'timeout');
    };
    await ctx.apply();
    ctx.api.updateAgent = real;
    return { ...ctx, real, landLate: () => (landLate as unknown as () => void)() };
  }

  const failRead = (api: Fleet, code: string) => {
    const realRead = api.readAgent.bind(api);
    api.readAgent = async () => {
      api.readAgent = realRead;
      throw new RetargetGatewayError('rejected', code);
    };
  };

  it('keeps the review asked by unresolved_intent through a run that could not read the agent (B1)', async () => {
    const { api, trail, apply, list, options, landLate } = await lostTowardsOldHandler();
    api.edit('agent_a', { description: 'owner edit' });
    await apply();
    expect(last(applies(trail, 'agent_a'))?.reasons).toContain('unresolved_intent');
    landLate();
    failRead(api, 'http_403');
    await apply();

    await planRetarget(list, api, options);
    const after = await apply();
    const verified = await verifyRetarget(list, trail.slice(), api, options);

    expect(after.ok).toBe(false);
    expect(last(applies(trail, 'agent_a'))?.reasons).toContain('manual_review_pending');
    expect(verified.ok).toBe(false);
  });

  it('keeps the review after unresolved_intent when the late PATCH lands before the next run (B3)', async () => {
    const { api, trail, apply, list, options, landLate } = await lostTowardsOldHandler();
    api.edit('agent_a', { description: 'owner edit' });
    await apply();
    landLate();

    await planRetarget(list, api, options);
    const after = await apply();
    const verified = await verifyRetarget(list, trail.slice(), api, options);

    expect(after.ok).toBe(false);
    expect(last(applies(trail, 'agent_a'))?.outcome).toBe('blocked');
    expect(verified.ok).toBe(false);
  });

  it.each([
    ['rollback_rejected:http_429', 'twice429'],
    ['rollback_rejected:http_403', 'rejected'],
    ['rollback_refused:precondition_unsupported', 'unsupported'],
    ['parameter_model_changed', 'parameterModel'],
  ])(
    'does not let an explicit rollback that wrote nothing (%s) settle the pending write (B2)',
    async (reason, mode) => {
      const { api, trail, apply, list, options, real, landLate } = await lostTowardsOldHandler();
      landLate();
      if (mode === 'parameterModel') {
        api.edit('agent_a', { model_parameters: { max_tokens: 512, model: 'gpt-6-luna' } });
      }
      let calls = 0;
      api.updateAgent = async (id, update, expected) => {
        calls += 1;
        if (mode === 'twice429') throw new RetargetGatewayError('transient', 'http_429');
        if (mode === 'rejected') throw new RetargetGatewayError('rejected', 'http_403');
        if (mode === 'unsupported') {
          api.legacy = true;
          throw new RetargetGatewayError('transient', 'http_429');
        }
        return real(id, update, expected);
      };
      const source = rollbackSourceRecord(list, trail.slice(), 'agent_a', options) as TrailRecord;
      const rollback = await rollbackRetarget(list, source, api, options);
      api.updateAgent = real;
      api.legacy = false;
      expect(rollback.reasons).toContain(reason);
      expect(calls).toBeLessThanOrEqual(2);

      await expect(
        resolveRetarget(list, 'agent_a', api, { ...options, trail: trail.slice() }),
      ).rejects.toThrow('refused:');
      await apply();
      expect(last(applies(trail, 'agent_a'))?.reasons).toContain('unresolved_intent');
    },
  );

  it('lets a rollback whose restore landed settle the pending write (B2 control)', async () => {
    const { api, trail, list, options, landLate } = await lostTowardsOldHandler();
    landLate();
    const source = rollbackSourceRecord(list, trail.slice(), 'agent_a', options) as TrailRecord;
    const rollback = await rollbackRetarget(list, source, api, options);
    expect(api.agents.agent_a.model).toBe(SOURCE.model);
    expect(rollback.outcome).toBe('rolled_back');

    await expect(
      resolveRetarget(list, 'agent_a', api, { ...options, trail: trail.slice() }),
    ).resolves.toMatchObject({ outcome: 'resolved' });
  });

  it('records a 429 then a 403 as a rejection that wrote nothing (R1)', async () => {
    const { api, trail, apply, list, options } = await lostTowardsOldHandler();
    let calls = 0;
    api.updateAgent = async () => {
      calls += 1;
      if (calls === 1) throw new RetargetGatewayError('transient', 'http_429');
      throw new RetargetGatewayError('rejected', 'http_403');
    };
    await apply();

    const record = last(applies(trail, 'agent_a')) as TrailRecord;
    expect(calls).toBe(2);
    expect(record.reasons).toEqual(['write_rejected:http_403', 'earlier_write_unconfirmed']);
    expect(record.warnings).not.toContain('rewrote_over_unconfirmed');
    await expect(
      resolveRetarget(list, 'agent_a', api, { ...options, trail: trail.slice() }),
    ).rejects.toThrow('refused:');
  });

  it('labels a refused write whose re-read failed without write_unconfirmed (R2)', async () => {
    const fresh = setup(['agent_a']);
    await planRetarget(fresh.list, fresh.api, fresh.options);
    fresh.api.updateAgent = async () => {
      failRead(fresh.api, 'http_503');
      throw new RetargetGatewayError('rejected', 'http_403');
    };
    await fresh.apply();
    const reasons = last(applies(fresh.trail, 'agent_a'))?.reasons;
    expect(reasons).toContain('write_rejected:http_403');
    expect(reasons).not.toContain(WRITE_UNCONFIRMED);
  });

  it('labels a refused write over a pending intent whose re-read failed with the marker (R2)', async () => {
    const { api, trail, apply } = await lostTowardsOldHandler();
    api.updateAgent = async () => {
      failRead(api, 'http_503');
      throw new RetargetGatewayError('rejected', 'http_403');
    };
    await apply();
    const reasons = last(applies(trail, 'agent_a'))?.reasons;
    expect(reasons).toContain('earlier_write_unconfirmed');
    expect(reasons).not.toContain(WRITE_UNCONFIRMED);
  });

  it('rolls back from the pending intent past a run whose own write was refused (R3)', async () => {
    const ctx = setup(['agent_a']);
    await planRetarget(ctx.list, ctx.api, ctx.options);
    const real = ctx.api.updateAgent.bind(ctx.api);
    let landLate: (() => Promise<void>) | null = null;
    ctx.api.updateAgent = async (id, update, expected) => {
      landLate = () => real(id, update, expected);
      throw new RetargetGatewayError('uncertain', 'timeout');
    };
    await ctx.apply();
    ctx.api.updateAgent = async () => {
      throw new RetargetGatewayError('rejected', 'http_403');
    };
    await ctx.apply();
    ctx.api.updateAgent = real;
    await (landLate as unknown as () => Promise<void>)();

    const source = rollbackSourceRecord(ctx.list, ctx.trail.slice(), 'agent_a', ctx.options);
    expect(source?.outcome).toBe('writing');
    const rollback = await rollbackRetarget(ctx.list, source as TrailRecord, ctx.api, ctx.options);
    expect(rollback.outcome).toBe('rolled_back');
  });
});

/** Committee r3 on #393: the guards that were left without a test. */
describe('committee r3 on #393', () => {
  const failNextRead = (api: Fleet, code: string) => {
    const realRead = api.readAgent.bind(api);
    api.readAgent = async () => {
      api.readAgent = realRead;
      throw new RetargetGatewayError('rejected', code);
    };
  };

  /** Run 1 loses the answer of a PATCH that never lands: its intent stays pending. */
  async function pendingIntentRun() {
    const ctx = setup(['agent_a']);
    await planRetarget(ctx.list, ctx.api, ctx.options);
    const real = ctx.api.updateAgent.bind(ctx.api);
    ctx.api.updateAgent = async () => {
      throw new RetargetGatewayError('uncertain', 'timeout');
    };
    await ctx.apply();
    ctx.api.updateAgent = real;
    return { ...ctx, real };
  }

  it('keeps the pending write when the rollback restore lands without the precondition (1)', async () => {
    const { api, trail, apply, list, options } = await pendingIntentRun();
    /** The late PATCH lands, then the restore reaches a handler without the precondition. */
    api.edit('agent_a', { ...TARGET });
    api.legacyPatches = true;
    const source = rollbackSourceRecord(list, trail.slice(), 'agent_a', options) as TrailRecord;
    const rollback = await rollbackRetarget(list, source, api, options);
    api.legacyPatches = false;

    expect(rollback.reasons).toContain('precondition_not_applied');
    expect(rollback.reasons).toContain('earlier_write_unconfirmed');
    await expect(
      resolveRetarget(list, 'agent_a', api, { ...options, trail: trail.slice() }),
    ).rejects.toThrow('refused:');
    await apply();
    expect(last(applies(trail, 'agent_a'))?.reasons).toContain('unresolved_intent');
  });

  it('asks no review for a write refused outright whose re-read failed, and the next run migrates (2)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    const real = api.updateAgent.bind(api);
    api.updateAgent = async () => {
      failNextRead(api, 'http_503');
      throw new RetargetGatewayError('rejected', 'http_403');
    };
    await apply();
    api.updateAgent = real;

    expect(last(applies(trail, 'agent_a'))?.reasons).toEqual([
      'write_rejected:http_403',
      'read_failed:http_503',
    ]);
    const next = await apply();
    expect(next.counts).toEqual({ migrated: 1 });
  });

  it('keeps the review for a 409 whose re-read failed: another writer changed the agent (2)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    const real = api.updateAgent.bind(api);
    api.updateAgent = async (id, update, expected) => {
      api.edit(id, { description: 'owner edit' });
      failNextRead(api, 'http_503');
      return real(id, update, expected);
    };
    await apply();
    api.updateAgent = real;

    expect(last(applies(trail, 'agent_a'))?.reasons).toEqual([
      'write_rejected:precondition_failed',
      'read_failed:http_503',
      'state_changed_after_failed_write',
      MANUAL_REVIEW,
    ]);
    const next = await apply();
    expect(next.counts).toEqual({ blocked: 1 });
    expect(last(applies(trail, 'agent_a'))?.reasons).toContain('manual_review_pending');
  });

  it('keeps review after a 429 observes a different revision and the final read fails', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    const read = api.readAgent.bind(api);
    let failFinal = false;
    api.updateAgent = async () => {
      api.edit('agent_a', { description: 'owner edit' });
      api.readAgent = async (id) => {
        if (failFinal) throw new RetargetGatewayError('rejected', 'http_503');
        failFinal = true;
        return read(id);
      };
      throw new RetargetGatewayError('transient', 'http_429');
    };
    await apply();
    api.readAgent = read;
    expect(last(applies(trail, 'agent_a'))?.reasons).toContain(MANUAL_REVIEW);
    await apply();
    expect(last(applies(trail, 'agent_a'))?.reasons).toContain('manual_review_pending');
  });

  it('refuses apply and verify with a changed key while an older intent is pending', async () => {
    const { api, trail, list, options } = await pendingIntentRun();
    api.edit('agent_a', { ...TARGET, tools: [] });
    const rotated = { ...options, digestKey: Buffer.alloc(32, 18) };
    await planRetarget(list, api, rotated);
    const count = api.writes.length;
    const result = await applyRetarget(list, api, { ...rotated, trail: trail.slice() });
    expect(result.ok).toBe(false);
    expect(api.writes).toHaveLength(count);
    const verification = await verifyRetarget(list, trail.slice(), api, rotated);
    expect(verification.ok).toBe(false);
    await expect(
      resolveRetarget(list, 'agent_a', api, { ...rotated, trail: trail.slice() }),
    ).rejects.toThrow('digest_key_mismatch');
  });

  it('does not let a prior skip under another key hide the old pending write', async () => {
    const { api, trail, list, options } = await pendingIntentRun();
    api.edit('agent_a', { ...TARGET, tools: [] });
    const rotated = { ...options, digestKey: Buffer.alloc(32, 18) };
    await planRetarget(list, api, rotated);
    const plan = last(trail) as TrailRecord;
    trail.push({ ...plan, mode: 'apply', outcome: 'skipped' });
    const verification = await verifyRetarget(list, trail.slice(), api, rotated);
    expect(verification.ok).toBe(false);
    expect(last(trail)?.reasons).toContain('digest_key_mismatch');
    const source = rollbackSourceRecord(list, trail.slice(), 'agent_a', rotated);
    expect(source?.digestKeyId).not.toBe(plan.digestKeyId);
    const rollback = await rollbackRetarget(list, source as TrailRecord, api, rotated);
    expect(rollback.outcome).toBe('blocked');
    expect(rollback.reasons).toContain('digest_key_mismatch');
  });

  it('allows a new key when the earlier intent was settled under its own key', async () => {
    const { api, trail, list, options, apply } = setup(['agent_a']);
    await planRetarget(list, api, options);
    await apply();
    const rotated = { ...options, digestKey: Buffer.alloc(32, 18) };
    await planRetarget(list, api, rotated);
    const result = await applyRetarget(list, api, { ...rotated, trail: trail.slice() });
    expect(result.counts).toEqual({ skipped: 1 });
  });

  it('does not mark a rollback from a migration as leaving an earlier write pending (3, P3)', async () => {
    const { api, trail, apply, list, options } = setup(['agent_a']);
    await planRetarget(list, api, options);
    await apply();
    api.updateAgent = async () => {
      throw new RetargetGatewayError('rejected', 'http_403');
    };
    const source = rollbackSourceRecord(list, trail.slice(), 'agent_a', options) as TrailRecord;
    expect(source.outcome).toBe('migrated');
    const rollback = await rollbackRetarget(list, source, api, options);

    expect(rollback.reasons).toEqual(['rollback_rejected:http_403', MANUAL_REVIEW]);
  });

  it('does not add the earlier marker to a restore already left write_unconfirmed (3, P5)', async () => {
    const { api, trail, list, options } = await pendingIntentRun();
    api.edit('agent_a', { ...TARGET });
    api.updateAgent = async () => {
      throw new RetargetGatewayError('uncertain', 'timeout');
    };
    const source = rollbackSourceRecord(list, trail.slice(), 'agent_a', options) as TrailRecord;
    const rollback = await rollbackRetarget(list, source, api, options);

    expect(rollback.reasons).toContain(WRITE_UNCONFIRMED);
    expect(rollback.reasons).not.toContain('earlier_write_unconfirmed');
  });
});
