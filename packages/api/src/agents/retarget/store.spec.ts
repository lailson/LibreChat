import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels } from '@librechat/data-schemas';
import type { AllMethods } from '@librechat/data-schemas';
import type { AgentSnapshot, RetargetGateway, RetargetList, TrailRecord } from './types';
import { applyRetarget, rollbackRetarget, verifyRetarget } from './engine';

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

function gateway(): RetargetGateway {
  return {
    async getAgent(id) {
      const agent = await methods.getAgentWithVersionCount({ id });
      return agent ? (JSON.parse(JSON.stringify(agent)) as AgentSnapshot) : null;
    },
    async getCatalog() {
      return { openAI: [SOURCE.model, TARGET.model] };
    },
    async updateAgent(id, update) {
      await methods.updateAgent({ id }, { ...update }, { updatingUserId: operator });
    },
  };
}

const list: RetargetList = {
  stack: 'canary',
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
    model_parameters: { model: SOURCE.model, max_tokens: 512 },
    subagents: { enabled: true, agent_ids: ['agent_store_child'] },
    edges: [{ from: 'agent_store_a', to: 'agent_store_child', edgeType: 'handoff' }],
  });
});

describe('retarget against the real agent store', () => {
  it('migrates, verifies and rolls back one agent with full history', async () => {
    const trail: TrailRecord[] = [];
    const options = { sink: (r: TrailRecord) => void trail.push(r) };

    const applied = await applyRetarget(list, gateway(), options);
    const verified = await verifyRetarget('canary', trail.slice(), gateway(), options);
    const rollback = await rollbackRetarget('canary', trail[0], gateway(), options);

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
    expect(stored?.model_parameters).toEqual({ model: SOURCE.model, max_tokens: 512 });
    expect(stored?.tools).toEqual(['file_search', 'lookup_mcp_server-one']);
    expect(stored?.mcpServerNames).toEqual(['server-one']);
  });

  it('does not write again on a second run', async () => {
    const trail: TrailRecord[] = [];
    const options = { sink: (r: TrailRecord) => void trail.push(r) };

    await applyRetarget(list, gateway(), options);
    const second = await applyRetarget(list, gateway(), options);

    expect(second.counts).toEqual({ skipped: 1 });
    expect(await methods.getAgentVersions({ id: 'agent_store_a' })).toHaveLength(2);
  });
});
