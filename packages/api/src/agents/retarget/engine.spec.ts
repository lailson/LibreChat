import type {
  TrailRecord,
  RetargetList,
  ModelCatalog,
  AgentSnapshot,
  AgentModelUpdate,
  RetargetGateway,
} from './types';
import type { ApplyOptions } from './engine';
import { planRetarget, rollbackRetarget, applyRetarget as applyEngine } from './engine';
import { RetargetGatewayError } from './types';
import { verifyRetarget } from './verify';

const TARGET = { provider: 'openAI', model: 'gpt-6-luna' };
const SOURCE = { provider: 'openAI', model: 'gpt-5.4-mini' };
const SENSITIVE_NAME = 'Synthetic Agent Name';
const SENSITIVE_INSTRUCTIONS = 'synthetic private instructions';

type WriteFault =
  | { kind: 'rejected'; code: string }
  | { kind: 'uncertain'; applied: boolean }
  /** A 429: refused before any handler saw it. */
  | { kind: 'transient' };

/** In-memory stand-in for the agents API with the semantics the engine relies on. */
class FakeAgentsApi implements RetargetGateway {
  agents = new Map<string, AgentSnapshot>();
  catalog: ModelCatalog = { openAI: ['gpt-5.4-mini', 'gpt-6-luna'] };
  writes: Array<{ id: string; update: AgentModelUpdate }> = [];
  reads = 0;
  writeFaults: WriteFault[] = [];
  readFaults = 0;
  /** Simulates a server-side rewrite of an unrelated field during the write. */
  sideEffect?: (agent: AgentSnapshot) => AgentSnapshot;
  private clock = 0;

  seed(agent: Partial<AgentSnapshot> & { id: string }): void {
    this.agents.set(agent.id, {
      name: SENSITIVE_NAME,
      instructions: SENSITIVE_INSTRUCTIONS,
      provider: SOURCE.provider,
      model: SOURCE.model,
      tools: ['file_search', 'web_search'],
      tool_resources: { file_search: { file_ids: ['file_a', 'file_b'] } },
      mcpServerNames: [],
      version: 3,
      updatedAt: this.tick(),
      ...agent,
    });
  }

  private tick(): string {
    this.clock += 1;
    return new Date(Date.UTC(2026, 0, 1, 0, 0, this.clock)).toISOString();
  }

  async getAgent(id: string): Promise<AgentSnapshot | null> {
    this.reads += 1;
    if (this.readFaults > 0) {
      this.readFaults -= 1;
      throw new RetargetGatewayError('transient', 'http_503');
    }
    const agent = this.agents.get(id);
    return agent ? structuredClone(agent) : null;
  }

  async getCatalog(): Promise<ModelCatalog> {
    return structuredClone(this.catalog);
  }

  private land(id: string, update: AgentModelUpdate): void {
    const current = this.agents.get(id);
    if (!current) throw new RetargetGatewayError('rejected', 'http_404');
    let next: AgentSnapshot = {
      ...current,
      ...update,
      version: (current.version ?? 0) + 1,
      updatedAt: this.tick(),
    };
    if (this.sideEffect) next = this.sideEffect(next);
    this.agents.set(id, next);
  }

  /** The server reads as one that checks the precondition. */
  async readAgent(id: string) {
    return { agent: await this.getAgent(id), preconditionSupported: true };
  }

  async updateAgent(id: string, update: AgentModelUpdate): Promise<void> {
    this.writes.push({ id, update: structuredClone(update) });
    const fault = this.writeFaults.shift();
    if (fault?.kind === 'rejected') throw new RetargetGatewayError('rejected', fault.code);
    if (fault?.kind === 'transient') throw new RetargetGatewayError('transient', 'http_429');
    if (fault?.kind === 'uncertain') {
      if (fault.applied) this.land(id, update);
      throw new RetargetGatewayError('uncertain', 'network');
    }
    this.land(id, update);
  }
}

const KEY = Buffer.alloc(32, 3);

function list(ids: string[]): RetargetList {
  return {
    stack: 'canary',
    origin: 'https://stack.example',
    tenantId: null,
    target: TARGET,
    agents: ids.map((id) => ({ id, from: SOURCE })),
  };
}

/** Runs the reviewed dry-run first, as the decision gate requires, then applies. */
async function applyRetarget(
  input: RetargetList,
  api: RetargetGateway,
  options: Omit<ApplyOptions, 'trail'>,
) {
  const planTrail: TrailRecord[] = [];
  await planRetarget(input, api, { ...options, sink: (r) => void planTrail.push(r) });
  return applyEngine(input, api, { ...options, trail: planTrail });
}

function setup() {
  const api = new FakeAgentsApi();
  const trail: TrailRecord[] = [];
  /** Intent records are covered in review.spec; here the trail holds outcomes only. */
  const options = {
    sink: (r: TrailRecord) => void (r.outcome === 'writing' || trail.push(r)),
    sleep: async () => undefined,
    digestKey: KEY,
  };
  return { api, trail, options };
}

describe('planRetarget (dry-run)', () => {
  it('reads only and reports what would change', async () => {
    const { api, trail, options } = setup();
    api.seed({ id: 'agent_a' });
    api.seed({ id: 'agent_b', model: 'gpt-4o' });

    const { summary, plans } = await planRetarget(
      list(['agent_a', 'agent_b', 'agent_c']),
      api,
      options,
    );

    expect(api.writes).toHaveLength(0);
    expect(plans.map((p) => [p.id, p.action])).toEqual([
      ['agent_a', 'migrate'],
      ['agent_b', 'block'],
      ['agent_c', 'block'],
    ]);
    expect(plans[1].reasons).toContain('source_mismatch');
    expect(plans[2].reasons).toContain('not_found');
    expect(summary.counts).toEqual({ planned: 1, blocked: 2 });
    expect(trail.map((r) => r.mode)).toEqual(['plan', 'plan', 'plan']);
  });

  it('blocks every agent when the stack does not serve the target model', async () => {
    const { api, options } = setup();
    api.catalog = { openAI: ['gpt-5.4-mini'] };
    api.seed({ id: 'agent_a' });

    const { plans } = await planRetarget(list(['agent_a']), api, options);

    expect(plans[0].action).toBe('block');
    expect(plans[0].reasons).toContain('target_not_in_catalog');
  });

  it.each([
    [
      'legacy OCR resource',
      { tool_resources: { ocr: { file_ids: ['f'] } } },
      'legacy_ocr_resource',
    ],
    [
      'effort the target rewrites',
      { model_parameters: { reasoning_effort: 'minimal' } },
      'effort_adjusted_by_target',
    ],
    [
      'a stale parameter model',
      { model_parameters: { model: 'gpt-4o' } },
      'parameter_model_stored',
    ],
  ])('blocks an agent with %s', async (_label, fields, reason) => {
    const { api, options } = setup();
    api.seed({ id: 'agent_a', ...(fields as Partial<AgentSnapshot>) });

    const { plans } = await planRetarget(list(['agent_a']), api, options);

    expect(plans[0].action).toBe('block');
    expect(plans[0].reasons).toContain(reason);
  });

  it('blocks a provider change while provider-specific parameters are set', async () => {
    const { api, options } = setup();
    api.seed({
      id: 'agent_a',
      provider: 'google',
      model: 'gemini-x',
      model_parameters: { thinkingLevel: 'low' },
    });
    api.catalog = { azure: ['gpt-6-luna'] };
    const input: RetargetList = {
      stack: 'canary',
      origin: 'https://stack.example',
      tenantId: null,
      target: { provider: 'azure', model: 'gpt-6-luna' },
      agents: [{ id: 'agent_a', from: { provider: 'google', model: 'gemini-x' } }],
    };

    const { plans } = await planRetarget(input, api, options);

    expect(plans[0].reasons).toContain('provider_change_with_parameters');
    expect(plans[0].warnings).toContain('provider_changes');
  });

  it('retries a transient read', async () => {
    const { api, options } = setup();
    api.seed({ id: 'agent_a' });
    api.readFaults = 2;

    const { plans } = await planRetarget(list(['agent_a']), api, options);

    expect(plans[0].action).toBe('migrate');
  });
});

describe('applyRetarget', () => {
  it('changes only provider and model, records one version and preserves the rest', async () => {
    const { api, trail, options } = setup();
    const mcpTool = 'lookup_mcp_server-one';
    api.seed({
      id: 'agent_a',
      tools: ['file_search', mcpTool],
      mcpServerNames: ['server-one'],
      subagents: { enabled: true, agent_ids: ['agent_child'] },
      edges: [{ from: 'agent_a', to: 'agent_child' }],
      model_parameters: { max_tokens: 1000 },
    });
    const before = structuredClone(api.agents.get('agent_a'));

    const summary = await applyRetarget(list(['agent_a']), api, options);

    const after = api.agents.get('agent_a')!;
    expect(summary).toEqual({ counts: { migrated: 1 }, ok: true, halted: false });
    expect(api.writes).toEqual([{ id: 'agent_a', update: { ...TARGET } }]);
    expect(after.model_parameters).toEqual({ max_tokens: 1000 });
    expect(after.version).toBe(before!.version! + 1);
    expect(after.tools).toEqual(before!.tools);
    expect(after.tool_resources).toEqual(before!.tool_resources);
    expect(after.mcpServerNames).toEqual(before!.mcpServerNames);
    expect(after.subagents).toEqual(before!.subagents);
    expect(trail[0]).toMatchObject({
      mode: 'apply',
      outcome: 'migrated',
      before: { model: SOURCE.model, version: 3 },
      after: { model: TARGET.model, parameterModel: null, version: 4 },
    });
  });

  it('keeps names, instructions and file ids out of the trail', async () => {
    const { api, trail, options } = setup();
    api.seed({ id: 'agent_a' });

    await applyRetarget(list(['agent_a']), api, options);

    const serialized = JSON.stringify(trail);
    expect(serialized).not.toContain(SENSITIVE_NAME);
    expect(serialized).not.toContain(SENSITIVE_INSTRUCTIONS);
    expect(serialized).not.toContain('file_a');
  });

  it('is idempotent: a second run writes nothing', async () => {
    const { api, trail, options } = setup();
    api.seed({ id: 'agent_a' });

    await applyRetarget(list(['agent_a']), api, options);
    const second = await applyRetarget(list(['agent_a']), api, options);

    expect(api.writes).toHaveLength(1);
    expect(second.counts).toEqual({ skipped: 1 });
    expect(trail[1].reasons).toEqual(['already_target']);
  });

  it('rolls an agent back when the write changed a preserved field', async () => {
    const { api, trail, options } = setup();
    api.seed({ id: 'agent_a' });
    api.sideEffect = (agent) =>
      agent.model === TARGET.model ? { ...agent, tools: ['file_search'] } : agent;

    const summary = await applyRetarget(list(['agent_a']), api, options);

    const final = api.agents.get('agent_a')!;
    expect(final.model).toBe(SOURCE.model);
    expect(api.writes.map((w) => w.update.model)).toEqual([TARGET.model, SOURCE.model]);
    expect(trail[0].reasons).toContain('preserved_changed:tools');
    /** The model is back, but the collateral change is not: that needs a human. */
    expect(trail[0].outcome).toBe('rollback_incomplete');
    expect(summary.ok).toBe(false);
  });

  it('does not roll back on its own when another write may have landed', async () => {
    const { api, trail, options } = setup();
    api.seed({ id: 'agent_a' });
    api.sideEffect = (agent) =>
      agent.model === TARGET.model ? { ...agent, version: (agent.version ?? 0) + 1 } : agent;

    await applyRetarget(list(['agent_a']), api, options);

    expect(trail[0].outcome).toBe('failed');
    expect(trail[0].reasons).toEqual(
      expect.arrayContaining(['concurrent_write', 'manual_review_version_history']),
    );
    expect(api.writes).toHaveLength(1);
  });

  it('fails closed on a rejected write and halts the rest of the fleet', async () => {
    const { api, trail, options } = setup();
    api.seed({ id: 'agent_a' });
    api.seed({ id: 'agent_b' });
    api.writeFaults = [{ kind: 'rejected', code: 'http_403' }];

    const summary = await applyRetarget(list(['agent_a', 'agent_b']), api, options);

    expect(api.writes).toHaveLength(1);
    expect(summary).toEqual({ counts: { failed: 1, not_attempted: 1 }, ok: false, halted: true });
    expect(trail[0].reasons).toContain('write_rejected:http_403');
    expect(api.agents.get('agent_b')!.model).toBe(SOURCE.model);
  });

  it('continues past failures up to maxFailures', async () => {
    const { api, options } = setup();
    api.seed({ id: 'agent_a' });
    api.seed({ id: 'agent_b' });
    api.writeFaults = [{ kind: 'rejected', code: 'http_400' }];

    const summary = await applyRetarget(list(['agent_a', 'agent_b']), api, {
      ...options,
      maxFailures: 1,
    });

    expect(summary.counts).toEqual({ failed: 1, migrated: 1 });
  });

  it('does not repeat a write that landed although the response was lost, nor count it', async () => {
    const { api, trail, options } = setup();
    api.seed({ id: 'agent_a' });
    api.writeFaults = [{ kind: 'uncertain', applied: true }];

    const summary = await applyRetarget(list(['agent_a']), api, options);

    /** No response confirmed the precondition: unconfirmed, and the run stops. */
    expect(api.writes).toHaveLength(1);
    expect(summary.halted).toBe(true);
    expect(trail[0].outcome).toBe('failed');
    expect(trail[0].reasons).toEqual(
      expect.arrayContaining(['unconfirmed_write:network', 'write_unconfirmed']),
    );
    expect(api.agents.get('agent_a')!.version).toBe(4);
  });

  it('retries once a write the server refused before handling it (429)', async () => {
    const { api, trail, options } = setup();
    api.seed({ id: 'agent_a' });
    api.writeFaults = [{ kind: 'transient' }];

    await applyRetarget(list(['agent_a']), api, options);

    expect(api.writes).toHaveLength(2);
    expect(trail[0].outcome).toBe('migrated');
  });

  it('does not retry after a lost answer, even when the agent reads unchanged', async () => {
    const { api, trail, options } = setup();
    api.seed({ id: 'agent_a' });
    api.seed({ id: 'agent_b' });
    /** The PATCH may still be in flight: a retry could be a second unprotected write. */
    api.writeFaults = [{ kind: 'uncertain', applied: false }];

    const summary = await applyRetarget(list(['agent_a', 'agent_b']), api, {
      ...options,
      maxFailures: 5,
    });

    expect(api.writes).toHaveLength(1);
    expect(summary.halted).toBe(true);
    expect(trail[0].reasons).toEqual(
      expect.arrayContaining(['uncertain_write:network', 'write_unconfirmed']),
    );
    expect(trail.find((r) => r.id === 'agent_b')?.outcome).toBe('not_attempted');
  });

  it('honors an explicit subset of the list', async () => {
    const { api, options } = setup();
    api.seed({ id: 'agent_a' });
    api.seed({ id: 'agent_b' });

    const summary = await applyRetarget(list(['agent_a', 'agent_b']), api, {
      ...options,
      only: new Set(['agent_b']),
    });

    expect(summary.counts).toEqual({ migrated: 1 });
    expect(api.agents.get('agent_a')!.model).toBe(SOURCE.model);
  });

  it('aborts before any write when the catalog cannot be read', async () => {
    const { api, options } = setup();
    api.seed({ id: 'agent_a' });
    api.getCatalog = async () => {
      throw new RetargetGatewayError('rejected', 'http_401');
    };

    await expect(applyRetarget(list(['agent_a']), api, options)).rejects.toThrow('http_401');
    expect(api.writes).toHaveLength(0);
  });
});

describe('rollbackRetarget', () => {
  async function migrated() {
    const ctx = setup();
    ctx.api.seed({ id: 'agent_a', model_parameters: { max_tokens: 10 } });
    await applyRetarget(list(['agent_a']), ctx.api, ctx.options);
    return { ...ctx, record: ctx.trail[0] };
  }

  it('restores the recorded provider and model of one agent', async () => {
    const { api, trail, options, record } = await migrated();

    const result = await rollbackRetarget(list(['agent_a']), record, api, options);

    const agent = api.agents.get('agent_a')!;
    expect(result.outcome).toBe('rolled_back');
    expect(agent.model).toBe(SOURCE.model);
    expect(agent.model_parameters).toEqual({ max_tokens: 10 });
    expect(trail[trail.length - 1]).toMatchObject({ mode: 'rollback', outcome: 'rolled_back' });
  });

  it('refuses when the agent is no longer on the target', async () => {
    const { api, options, record } = await migrated();
    api.agents.set('agent_a', { ...api.agents.get('agent_a')!, model: 'gpt-x' });
    const writes = api.writes.length;

    const result = await rollbackRetarget(list(['agent_a']), record, api, options);

    expect(result.outcome).toBe('blocked');
    expect(result.reasons).toEqual(['not_on_target']);
    expect(api.writes).toHaveLength(writes);
  });

  it('warns but keeps later edits when the agent changed after migration', async () => {
    const { api, options, record } = await migrated();
    api.agents.set('agent_a', { ...api.agents.get('agent_a')!, tools: ['web_search'] });

    const result = await rollbackRetarget(list(['agent_a']), record, api, options);

    expect(result.outcome).toBe('rolled_back');
    expect(result.warnings).toContain('edited_since_migration');
    expect(api.agents.get('agent_a')!.tools).toEqual(['web_search']);
  });

  it('refuses a record that is not a successful migration', async () => {
    const { api, options, record } = await migrated();

    const result = await rollbackRetarget(
      list(['agent_a']),
      { ...record, outcome: 'blocked' },
      api,
      options,
    );

    expect(result.outcome).toBe('blocked');
    expect(result.reasons).toEqual(['record_not_migrated']);
  });
});

describe('verifyRetarget', () => {
  it('passes migrated agents and flags drift from the pre-migration state', async () => {
    const { api, trail, options } = setup();
    api.seed({ id: 'agent_a' });
    api.seed({ id: 'agent_b' });
    await applyRetarget(list(['agent_a', 'agent_b']), api, options);
    const records = trail.slice();
    api.agents.set('agent_b', { ...api.agents.get('agent_b')!, tool_resources: {} });
    const writes = api.writes.length;

    const summary = await verifyRetarget(list(['agent_a', 'agent_b']), records, api, options);

    expect(api.writes).toHaveLength(writes);
    expect(summary.counts).toEqual({ verified: 1, verify_failed: 1 });
    expect(trail[trail.length - 1]!.reasons).toContain('preserved_changed:files');
  });
});
