import { createHash } from 'node:crypto';
import type {
  TrailRecord,
  RetargetList,
  ModelCatalog,
  AgentSnapshot,
  RetargetGateway,
  AgentModelUpdate,
} from './types';
import { applyRetarget, planRetarget, rollbackRetarget } from './engine';
import { RetargetGatewayError } from './types';
import { verifyRetarget } from './verify';
import { observe } from './fingerprint';

/**
 * Regression cases for the review of the first head: each `describe` reproduces one
 * hypothesis with synthetic data.
 */
const TARGET = { provider: 'openAI', model: 'gpt-6-luna' };
const SOURCE = { provider: 'openAI', model: 'gpt-5.4-mini' };
const KEY = Buffer.alloc(32, 7);

/** Agents API stand-in with a hook that runs another writer between our read and our write. */
class RacingApi implements RetargetGateway {
  agents = new Map<string, AgentSnapshot>();
  catalog: ModelCatalog = { openAI: [SOURCE.model, TARGET.model] };
  writes: Array<{ id: string; update: AgentModelUpdate }> = [];
  /** Runs once, right before the next write lands, as a concurrent editor would. */
  beforeNextWrite?: (agent: AgentSnapshot) => AgentSnapshot;
  private clock = 0;

  seed(agent: Partial<AgentSnapshot> & { id: string }): void {
    this.agents.set(agent.id, {
      provider: SOURCE.provider,
      model: SOURCE.model,
      tools: ['file_search'],
      version: 1,
      updatedAt: this.tick(),
      ...agent,
    });
  }

  tick(): string {
    this.clock += 1;
    return `rev-${this.clock}`;
  }

  /** What an editor's own save does: merge fields, one more version. */
  edit(id: string, fields: Partial<AgentSnapshot>): void {
    const current = this.agents.get(id)!;
    this.agents.set(id, {
      ...current,
      ...fields,
      version: (current.version ?? 0) + 1,
      updatedAt: this.tick(),
    });
  }

  async getAgent(id: string) {
    const agent = this.agents.get(id);
    return agent ? structuredClone(agent) : null;
  }

  async getCatalog() {
    return structuredClone(this.catalog);
  }

  /** The server reads as one that checks the precondition. */
  async readAgent(id: string) {
    return { agent: await this.getAgent(id), preconditionSupported: true };
  }

  async updateAgent(id: string, update: AgentModelUpdate) {
    this.writes.push({ id, update: structuredClone(update) });
    const hook = this.beforeNextWrite;
    this.beforeNextWrite = undefined;
    if (hook) {
      const raced = hook(this.agents.get(id)!);
      this.agents.set(id, { ...raced, version: (raced.version ?? 0) + 1, updatedAt: this.tick() });
    }
    this.edit(id, update as Partial<AgentSnapshot>);
  }
}

const list = (ids: string[], stack = 'canary'): RetargetList => ({
  stack,
  origin: 'https://stack.example',
  tenantId: null,
  target: TARGET,
  agents: ids.map((id) => ({ id, from: SOURCE })),
});

function setup() {
  const api = new RacingApi();
  const trail: TrailRecord[] = [];
  const options = {
    sink: (r: TrailRecord) => void trail.push(r),
    sleep: async () => undefined,
    digestKey: KEY,
  };
  return { api, trail, options };
}

async function planned(ctx: ReturnType<typeof setup>, ids: string[]) {
  await planRetarget(list(ids), ctx.api, ctx.options);
  return { ...ctx.options, trail: ctx.trail.slice() };
}

describe('H1: verify must check model_parameters.model', () => {
  it('fails an agent whose stored parameter model went back to the source', async () => {
    const ctx = setup();
    ctx.api.seed({ id: 'agent_a' });
    await applyRetarget(list(['agent_a']), ctx.api, await planned(ctx, ['agent_a']));
    ctx.api.edit('agent_a', { model_parameters: { model: SOURCE.model } });

    const summary = await verifyRetarget(
      list(['agent_a']),
      ctx.trail.slice(),
      ctx.api,
      ctx.options,
    );

    expect(summary.counts).toEqual({ verify_failed: 1 });
    expect(ctx.trail[ctx.trail.length - 1].reasons).toContain('parameter_model_not_target');
  });
});

describe('H3: a concurrent edit between our read and our write', () => {
  it('never sends model_parameters, so an editor parameter change cannot be overwritten', async () => {
    const ctx = setup();
    ctx.api.seed({ id: 'agent_a', model_parameters: { model: SOURCE.model, temperature: 0.2 } });
    ctx.api.beforeNextWrite = (agent) => ({
      ...agent,
      model_parameters: { ...agent.model_parameters, temperature: 0.9 },
    });

    const summary = await applyRetarget(
      list(['agent_a']),
      ctx.api,
      await planned(ctx, ['agent_a']),
    );

    expect(ctx.api.writes).toHaveLength(0);
    expect(ctx.trail[ctx.trail.length - 1].reasons).toContain('parameter_model_stored');
    expect(summary.ok).toBe(false);
  });

  it('does not overwrite a concurrent model choice with an automatic rollback', async () => {
    const ctx = setup();
    ctx.api.seed({ id: 'agent_a' });
    ctx.api.beforeNextWrite = (agent) => ({ ...agent, name: 'renamed by the owner' });

    const summary = await applyRetarget(
      list(['agent_a']),
      ctx.api,
      await planned(ctx, ['agent_a']),
    );

    const record = ctx.trail[ctx.trail.length - 1];
    expect(ctx.api.writes).toHaveLength(1);
    expect(record.outcome).toBe('failed');
    expect(record.reasons).toEqual(
      expect.arrayContaining(['concurrent_write', 'manual_review_version_history']),
    );
    expect(ctx.api.agents.get('agent_a')!.name).toBe('renamed by the owner');
    expect(summary.halted).toBe(true);
  });

  it('does not report a rollback as clean when another write landed during it', async () => {
    const ctx = setup();
    ctx.api.seed({ id: 'agent_a' });
    await applyRetarget(list(['agent_a']), ctx.api, await planned(ctx, ['agent_a']));
    const migrated = ctx.trail.find((r) => r.mode === 'apply')!;
    ctx.api.beforeNextWrite = (agent) => ({
      ...agent,
      model_parameters: { model: 'chosen-by-owner' },
    });

    const result = await rollbackRetarget(list(['agent_a']), migrated, ctx.api, ctx.options);

    expect(result.outcome).not.toBe('rolled_back');
    expect(result.reasons).toContain('concurrent_write');
  });

  it('blocks an agent edited after the reviewed dry-run', async () => {
    const ctx = setup();
    ctx.api.seed({ id: 'agent_a' });
    const options = await planned(ctx, ['agent_a']);
    ctx.api.edit('agent_a', { name: 'edited after plan' });

    await applyRetarget(list(['agent_a']), ctx.api, options);

    expect(ctx.api.writes).toHaveLength(0);
    expect(ctx.trail[ctx.trail.length - 1].reasons).toContain('changed_since_plan');
  });

  it('blocks an agent the dry-run never covered', async () => {
    const ctx = setup();
    ctx.api.seed({ id: 'agent_a' });

    await applyRetarget(list(['agent_a']), ctx.api, { ...ctx.options, trail: [] });

    expect(ctx.api.writes).toHaveLength(0);
    expect(ctx.trail[0].reasons).toContain('not_planned');
  });
});

describe('H4: verify with nothing to verify', () => {
  it('is not a success', async () => {
    const ctx = setup();

    const summary = await verifyRetarget(list(['agent_a']), [], ctx.api, ctx.options);

    expect(summary.ok).toBe(false);
  });

  it('ignores records of another stack', async () => {
    const ctx = setup();
    ctx.api.seed({ id: 'agent_a' });
    await applyRetarget(list(['agent_a']), ctx.api, await planned(ctx, ['agent_a']));

    const summary = await verifyRetarget(
      list(['agent_a'], 'other-stack'),
      ctx.trail.slice(),
      ctx.api,
      ctx.options,
    );

    expect(summary.ok).toBe(false);
    expect(summary.counts).toEqual({ verify_failed: 1 });
    expect(ctx.trail[ctx.trail.length - 1].reasons).toEqual(['not_migrated:none']);
  });
});

describe('H5: digests must not be confirmable offline', () => {
  it('keys every digest so a guessed value cannot be checked without the key', () => {
    const agent: AgentSnapshot = { id: 'agent_a', tools: ['web_search'] };
    const plain = createHash('sha256')
      .update(JSON.stringify(['web_search']))
      .digest('hex');

    const keyed = observe(agent, KEY).facets.tools.digest;
    const otherKey = observe(agent, Buffer.alloc(32, 9)).facets.tools.digest;

    expect(keyed).not.toBe(plain);
    expect(keyed).not.toBe(otherKey);
  });

  it('refuses to compare against a trail written with another key', async () => {
    const ctx = setup();
    ctx.api.seed({ id: 'agent_a' });
    await applyRetarget(list(['agent_a']), ctx.api, await planned(ctx, ['agent_a']));

    const summary = await verifyRetarget(list(['agent_a']), ctx.trail.slice(), ctx.api, {
      ...ctx.options,
      digestKey: Buffer.alloc(32, 9),
    });

    expect(summary.ok).toBe(false);
    expect(ctx.trail[ctx.trail.length - 1].reasons).toContain('digest_key_mismatch');
  });
});

describe('Astra: the trail must record the intent before the write', () => {
  it('has a writing record on disk when the PATCH is sent', async () => {
    const ctx = setup();
    ctx.api.seed({ id: 'agent_a' });
    const options = await planned(ctx, ['agent_a']);
    let lastBeforeWrite: TrailRecord | undefined;
    ctx.api.beforeNextWrite = (agent) => {
      lastBeforeWrite = ctx.trail[ctx.trail.length - 1];
      return { ...agent, version: (agent.version ?? 0) - 1 };
    };

    await applyRetarget(list(['agent_a']), ctx.api, options);

    expect(lastBeforeWrite).toMatchObject({ mode: 'apply', id: 'agent_a', outcome: 'writing' });
    expect(lastBeforeWrite!.before).not.toBeNull();
  });

  it('can roll back from a writing record left by an interrupted run', async () => {
    const ctx = setup();
    ctx.api.seed({ id: 'agent_a' });
    const options = await planned(ctx, ['agent_a']);
    await applyRetarget(list(['agent_a']), ctx.api, options);
    const intent = ctx.trail.find((r) => r.outcome === 'writing')!;

    const result = await rollbackRetarget(list(['agent_a']), intent, ctx.api, ctx.options);

    expect(result.outcome).toBe('rolled_back');
    expect(ctx.api.agents.get('agent_a')!.model).toBe(SOURCE.model);
  });
});

describe('Astra: trail provenance and recovery after an unreadable write', () => {
  it('refuses to roll back from a record of another stack', async () => {
    const ctx = setup();
    ctx.api.seed({ id: 'agent_a' });
    await applyRetarget(list(['agent_a']), ctx.api, await planned(ctx, ['agent_a']));
    const migrated = ctx.trail.find((r) => r.mode === 'apply' && r.outcome === 'migrated')!;
    const writes = ctx.api.writes.length;

    const result = await rollbackRetarget(
      list(['agent_a'], 'other-stack'),
      migrated,
      ctx.api,
      ctx.options,
    );

    expect(result.reasons).toEqual(['record_out_of_scope']);
    expect(ctx.api.writes).toHaveLength(writes);
  });

  it('refuses a record whose source model is not the one the list approved', async () => {
    const ctx = setup();
    ctx.api.seed({ id: 'agent_a' });
    await applyRetarget(list(['agent_a']), ctx.api, await planned(ctx, ['agent_a']));
    const migrated = ctx.trail.find((r) => r.mode === 'apply' && r.outcome === 'migrated')!;
    const forged = { ...migrated, from: { provider: 'openAI', model: 'gpt-4o' } };

    const result = await rollbackRetarget(list(['agent_a']), forged, ctx.api, ctx.options);

    expect(result.reasons).toEqual(['record_not_in_list']);
  });

  it('records a write whose response was lost and whose re-read failed, then reconciles it', async () => {
    const ctx = setup();
    ctx.api.seed({ id: 'agent_a' });
    const options = await planned(ctx, ['agent_a']);
    const realUpdate = ctx.api.updateAgent.bind(ctx.api);
    const realGet = ctx.api.getAgent.bind(ctx.api);
    let readsDown = false;
    ctx.api.updateAgent = async (id, update) => {
      await realUpdate(id, update);
      readsDown = true;
      throw new RetargetGatewayError('uncertain', 'network');
    };
    ctx.api.getAgent = async (id) => {
      if (readsDown) throw new RetargetGatewayError('transient', 'http_503');
      return realGet(id);
    };

    const first = await applyRetarget(list(['agent_a']), ctx.api, options);
    readsDown = false;
    ctx.api.updateAgent = realUpdate;
    const second = await applyRetarget(list(['agent_a']), ctx.api, {
      ...ctx.options,
      trail: ctx.trail.slice(),
    });
    const verified = await verifyRetarget(
      list(['agent_a']),
      ctx.trail.slice(),
      ctx.api,
      ctx.options,
    );

    expect(first.ok).toBe(false);
    expect(ctx.trail.some((r) => r.outcome === 'writing')).toBe(true);
    expect(
      ctx.trail.some((r) => r.reasons.some((reason) => reason.startsWith('unverified_write'))),
    ).toBe(true);
    expect(second.counts).toEqual({ migrated: 1 });
    expect(ctx.api.writes).toHaveLength(1);
    expect(verified.counts).toEqual({ verified: 1 });
  });

  it('verify fails every listed agent that was not migrated', async () => {
    const ctx = setup();
    ctx.api.seed({ id: 'agent_a' });
    ctx.api.seed({ id: 'agent_b', model_parameters: { model: SOURCE.model } });
    await applyRetarget(
      list(['agent_a', 'agent_b']),
      ctx.api,
      await planned(ctx, ['agent_a', 'agent_b']),
    );

    const summary = await verifyRetarget(
      list(['agent_a', 'agent_b']),
      ctx.trail.slice(),
      ctx.api,
      ctx.options,
    );

    expect(summary.counts).toEqual({ verified: 1, verify_failed: 1 });
    expect(ctx.trail[ctx.trail.length - 1].reasons).toEqual(['not_migrated:blocked']);
  });
});
