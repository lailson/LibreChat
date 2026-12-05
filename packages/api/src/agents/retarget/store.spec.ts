import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels, AgentPreconditionError } from '@librechat/data-schemas';
import type { AllMethods } from '@librechat/data-schemas';
import type { AgentSnapshot, RetargetGateway, RetargetList, TrailRecord } from './types';
import { applyRetarget, planRetarget, rollbackRetarget } from './engine';
import { RetargetGatewayError } from './types';
import { verifyRetarget } from './verify';

/**
 * Runs the engine against the real `updateAgent` / `getAgentWithVersionCount` the agents
 * routes call, serialized through JSON as the HTTP response is. It proves the assumptions the
 * engine verifies against: a provider/model write records exactly one version and leaves every
 * other stored field byte-for-byte equal.
 */
let mongod: MongoMemoryServer;
let methods: AllMethods;
const operator = new mongoose.Types.ObjectId().toString();
const author = new mongoose.Types.ObjectId();

const SOURCE = { provider: 'openAI', model: 'gpt-5.4-mini' };
const TARGET = { provider: 'openAI', model: 'gpt-6-luna' };

/** Runs another editor's save between our read and our write, once. */
let beforeNextWrite: (() => Promise<void>) | undefined;

function gateway(): RetargetGateway {
  return {
    async getAgent(id) {
      const agent = await methods.getAgentWithVersionCount({ id });
      return agent ? (JSON.parse(JSON.stringify(agent)) as AgentSnapshot) : null;
    },
    async getCatalog() {
      return { openAI: [SOURCE.model, TARGET.model] };
    },
    /** This store checks the precondition: the agents API announces it on its read. */
    async readAgent(id) {
      return { agent: await this.getAgent(id), preconditionSupported: true };
    },
    async updateAgent(id, update, expected) {
      const race = beforeNextWrite;
      beforeNextWrite = undefined;
      await race?.();
      /** What `PATCH /api/agents/:id` does with `expected`: a 409 becomes a rejection. */
      try {
        await methods.updateAgent({ id }, { ...update }, { updatingUserId: operator, expected });
      } catch (error) {
        if (error instanceof AgentPreconditionError) {
          throw new RetargetGatewayError('rejected', 'precondition_failed');
        }
        throw error;
      }
    },
  };
}

const list: RetargetList = {
  stack: 'canary',
  origin: 'https://stack.example',
  tenantId: null,
  target: TARGET,
  agents: [{ id: 'agent_store_a', from: SOURCE }],
};

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  createModels(mongoose);
  methods = createMethods(mongoose) as AllMethods;
  await mongoose.connect(mongod.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(async () => {
  await mongoose.models.Agent.deleteMany({});
  await methods.createAgent({
    id: 'agent_store_a',
    name: 'Synthetic',
    author,
    ...SOURCE,
    instructions: 'synthetic',
    tools: ['file_search', 'lookup_mcp_server-one'],
    mcpServerNames: ['server-one'],
    tool_resources: { file_search: { file_ids: ['file_a'] } },
    model_parameters: { max_tokens: 512 },
    subagents: { enabled: true, agent_ids: ['agent_store_child'] },
    edges: [{ from: 'agent_store_a', to: 'agent_store_child', edgeType: 'handoff' }],
  });
});

const KEY = Buffer.alloc(32, 11);

/** The last element, without `Array.prototype.at` (the package targets ES2021). */
const last = <T>(items: T[]): T | undefined => items[items.length - 1];

function setup() {
  const trail: TrailRecord[] = [];
  const options = { sink: (r: TrailRecord) => void trail.push(r), digestKey: KEY };
  const apply = async () => {
    await planRetarget(list, gateway(), options);
    return applyRetarget(list, gateway(), { ...options, trail: trail.slice() });
  };
  return { trail, options, apply };
}

describe('retarget against the real agent store', () => {
  it('migrates, verifies and rolls back one agent with full history', async () => {
    const { trail, options, apply } = setup();

    const applied = await apply();
    const verified = await verifyRetarget(list, trail.slice(), gateway(), options);
    const migrated = trail.find((r) => r.mode === 'apply' && r.outcome === 'migrated')!;
    const rollback = await rollbackRetarget(list, migrated, gateway(), options);

    expect(applied).toEqual({ counts: { migrated: 1 }, ok: true, halted: false });
    expect(verified.counts).toEqual({ verified: 1 });
    expect(rollback.outcome).toBe('rolled_back');

    const versions = (await methods.getAgentVersions({ id: 'agent_store_a' })) ?? [];
    expect(versions.map((v) => (v as { model?: string }).model)).toEqual([
      SOURCE.model,
      TARGET.model,
      SOURCE.model,
    ]);
    const stored = await methods.getAgent({ id: 'agent_store_a' });
    expect(stored?.model_parameters).toEqual({ max_tokens: 512 });
    expect(stored?.tools).toEqual(['file_search', 'lookup_mcp_server-one']);
    expect(stored?.mcpServerNames).toEqual(['server-one']);
  });

  it('does not write again on a second run', async () => {
    const { apply } = setup();

    await apply();
    const second = await apply();

    expect(second.counts).toEqual({ skipped: 1 });
    expect(await methods.getAgentVersions({ id: 'agent_store_a' })).toHaveLength(2);
  });

  it('refuses to write over an editor parameter change saved between our read and our write', async () => {
    const { trail, apply } = setup();
    beforeNextWrite = async () => {
      await methods.updateAgent(
        { id: 'agent_store_a' },
        { model_parameters: { max_tokens: 1024 } },
        { updatingUserId: operator },
      );
    };

    const summary = await apply();

    const stored = await methods.getAgent({ id: 'agent_store_a' });
    const record = trail[trail.length - 1];
    expect(stored?.model_parameters).toEqual({ max_tokens: 1024 });
    expect(stored?.model).toBe(SOURCE.model);
    expect(record.outcome).toBe('failed');
    expect(record.reasons).toEqual(
      expect.arrayContaining([
        'write_rejected:precondition_failed',
        'manual_review_version_history',
      ]),
    );
    expect(summary.halted).toBe(true);
  });

  it('keeps a concurrent model choice: the precondition refuses our write', async () => {
    const { trail, apply } = setup();
    beforeNextWrite = async () => {
      await methods.updateAgent(
        { id: 'agent_store_a' },
        { model: 'gpt-4o' },
        { updatingUserId: operator },
      );
    };

    const result = await apply();

    expect(result.ok).toBe(false);
    expect(last(trail)?.reasons).toContain('write_rejected:precondition_failed');
    expect((await methods.getAgent({ id: 'agent_store_a' }))?.model).toBe('gpt-4o');
    const versions = (await methods.getAgentVersions({ id: 'agent_store_a' })) ?? [];
    expect(versions.map((v) => (v as { model?: string }).model)).toEqual([SOURCE.model, 'gpt-4o']);
  });

  it('does not certify a failure that needs review merely by applying again', async () => {
    const { trail, options, apply } = setup();
    beforeNextWrite = async () => {
      await methods.updateAgent(
        { id: 'agent_store_a' },
        { model: TARGET.model, model_parameters: { max_tokens: 1024 } },
        { updatingUserId: operator },
      );
    };
    expect((await apply()).ok).toBe(false);

    const second = await applyRetarget(list, gateway(), { ...options, trail: trail.slice() });
    const verified = await verifyRetarget(list, trail.slice(), gateway(), options);

    expect(second.counts).toEqual({ blocked: 1 });
    expect(verified.ok).toBe(false);
  });

  it('a lost PATCH that lands later without the precondition is the only one sent', async () => {
    const { trail, options } = setup();
    const api = gateway();
    const realUpdate = api.updateAgent.bind(api);
    let sent = 0;
    let delayed: (() => Promise<unknown>) | undefined;
    api.updateAgent = async (id, body) => {
      sent += 1;
      /** An old handler: the same store write, without `expected`. */
      delayed = () => methods.updateAgent({ id }, { ...body }, { updatingUserId: operator });
      throw new RetargetGatewayError('uncertain', 'timeout');
    };
    await planRetarget(list, api, options);

    const first = await applyRetarget(list, api, { ...options, trail: trail.slice() });
    await delayed?.();
    api.updateAgent = realUpdate;
    const second = await applyRetarget(list, api, { ...options, trail: trail.slice() });

    expect(sent).toBe(1);
    expect(first.halted).toBe(true);
    expect(second.ok).toBe(true);
    expect(trail[trail.length - 1].reasons).toContain('reconciled_intent');
    const versions = (await methods.getAgentVersions({ id: 'agent_store_a' })) ?? [];
    expect(versions.map((v) => (v as { model?: string }).model)).toEqual([
      SOURCE.model,
      TARGET.model,
    ]);
  });

  it('a timed-out PATCH that still runs cannot undo a later clean rollback', async () => {
    const { trail, options } = setup();
    const api = gateway();
    const realUpdate = api.updateAgent.bind(api);
    let first = true;
    let delayed: (() => Promise<void>) | undefined;
    api.updateAgent = async (id, body, expected) => {
      if (first) {
        first = false;
        delayed = () => realUpdate(id, body, expected);
        throw new RetargetGatewayError('uncertain', 'network');
      }
      await realUpdate(id, body, expected);
    };
    await planRetarget(list, api, options);
    /** The lost answer stops the run without a retry; the next apply writes again. */
    const stopped = await applyRetarget(list, api, { ...options, trail: trail.slice() });
    expect(stopped.halted).toBe(true);
    expect((await applyRetarget(list, api, { ...options, trail: trail.slice() })).ok).toBe(true);
    const migrated = trail.find((r) => r.outcome === 'migrated') as TrailRecord;
    expect((await rollbackRetarget(list, migrated, api, options)).outcome).toBe('rolled_back');

    await expect(delayed?.()).rejects.toThrow('precondition_failed');

    expect((await methods.getAgent({ id: 'agent_store_a' }))?.model).toBe(SOURCE.model);
    const versions = (await methods.getAgentVersions({ id: 'agent_store_a' })) ?? [];
    expect(versions.map((v) => (v as { model?: string }).model)).toEqual([
      SOURCE.model,
      TARGET.model,
      SOURCE.model,
    ]);
  });

  it('blocks an agent that stores the model in its parameters, writing nothing', async () => {
    await methods.updateAgent(
      { id: 'agent_store_a' },
      { model_parameters: { model: SOURCE.model, max_tokens: 512 } },
      { updatingUserId: operator },
    );
    const { trail, apply } = setup();
    const versions = (await methods.getAgentVersions({ id: 'agent_store_a' }))?.length;

    await apply();

    expect(trail[trail.length - 1].reasons).toContain('parameter_model_stored');
    expect(await methods.getAgentVersions({ id: 'agent_store_a' })).toHaveLength(versions!);
  });
});
