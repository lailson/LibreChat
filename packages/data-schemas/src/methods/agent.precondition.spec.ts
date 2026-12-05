import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { IAgent } from '..';
import { AgentPreconditionError } from './agentPrecondition';
import { tenantStorage } from '~/config/tenantContext';
import { createAgentMethods } from './agent';
import { createModels } from '~/models';

jest.mock('~/config/winston', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));

/**
 * Optimistic concurrency for `updateAgent`: with `expected`, the write lands only if the stored
 * agent still matches what the caller read, decided inside the same `findOneAndUpdate` filter.
 */
let mongoServer: InstanceType<typeof MongoMemoryServer>;
let Agent: mongoose.Model<IAgent>;
let methods: ReturnType<typeof createAgentMethods>;
const author = new mongoose.Types.ObjectId();
const editor = new mongoose.Types.ObjectId().toString();

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  createModels(mongoose);
  Agent = mongoose.models.Agent as mongoose.Model<IAgent>;
  methods = createAgentMethods(mongoose, {
    removeAllPermissions: async () => undefined,
    getActions: async () => [],
    getSoleOwnedResourceIds: async () => [],
    getUserPrincipals: async () => [],
    findAccessibleResources: async () => [],
    isExternalSkillId: () => false,
  } as unknown as Parameters<typeof createAgentMethods>[1]);
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  await Agent.deleteMany({});
});

async function seed(id = 'agent_cas') {
  await methods.createAgent({
    id,
    name: 'Synthetic',
    author,
    provider: 'openAI',
    model: 'gpt-5.4-mini',
    model_parameters: { max_tokens: 512 },
  });
  return read(id);
}

/** What a client sees: the expanded read's `updatedAt`, version count, provider and model. */
async function read(id = 'agent_cas') {
  const agent = (await methods.getAgentWithVersionCount({ id })) as IAgent & {
    version: number;
    updatedAt: Date;
  };
  return {
    agent,
    expected: {
      updatedAt: new Date(agent.updatedAt).toISOString(),
      version: agent.version,
      provider: agent.provider,
      model: agent.model ?? null,
    },
  };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return null;
  } catch (error) {
    return error;
  }
}

describe('updateAgent with an expected revision', () => {
  it('applies the write when nothing changed since the read', async () => {
    const { expected } = await seed();

    const updated = await methods.updateAgent(
      { id: 'agent_cas' },
      { provider: 'openAI', model: 'gpt-6-luna' },
      { updatingUserId: editor, expected },
    );

    expect(updated?.model).toBe('gpt-6-luna');
    expect(updated?.versions).toHaveLength(2);
  });

  it('refuses a stale read and leaves the editor change and history untouched', async () => {
    const { expected } = await seed();
    await methods.updateAgent(
      { id: 'agent_cas' },
      { model_parameters: { max_tokens: 1024 } },
      { updatingUserId: editor },
    );

    const error = await rejection(
      methods.updateAgent(
        { id: 'agent_cas' },
        { provider: 'openAI', model: 'gpt-6-luna' },
        { updatingUserId: editor, expected },
      ),
    );

    const stored = await methods.getAgent({ id: 'agent_cas' }, {});
    expect(error).toBeInstanceOf(AgentPreconditionError);
    expect(error).toMatchObject({ statusCode: 409, code: 'agent_precondition_failed' });
    expect((error as AgentPreconditionError).details.fields).toEqual(
      expect.arrayContaining(['updatedAt', 'version']),
    );
    expect(stored?.model).toBe('gpt-5.4-mini');
    expect(stored?.model_parameters).toEqual({ max_tokens: 1024 });
    expect(stored?.versions).toHaveLength(2);
  });

  it.each([
    ['provider', { provider: 'azure' }],
    ['model', { model: 'gpt-4o' }],
    ['version', { version: 7 }],
    ['updatedAt', { updatedAt: '2020-01-01T00:00:00.000Z' }],
  ])('names a mismatched %s without echoing values', async (field, override) => {
    const { expected } = await seed();

    const error = (await rejection(
      methods.updateAgent(
        { id: 'agent_cas' },
        { name: 'renamed' },
        { updatingUserId: editor, expected: { ...expected, ...override } },
      ),
    )) as AgentPreconditionError;

    expect(error.details.fields).toEqual([field]);
    expect(JSON.stringify(error.details)).not.toMatch(/gpt|azure|2020|openAI/);
    expect((await methods.getAgent({ id: 'agent_cas' }))?.name).toBe('Synthetic');
  });

  it('lets exactly one of several racing writers with the same read win', async () => {
    for (let round = 0; round < 10; round++) {
      await Agent.deleteMany({});
      const { expected } = await seed();

      const results = await Promise.allSettled(
        ['gpt-6-luna', 'gpt-6-terra', 'gpt-6.1-sol', 'gpt-5.4', 'gpt-5.4-nano'].map((model) =>
          methods.updateAgent(
            { id: 'agent_cas' },
            { provider: 'openAI', model },
            { updatingUserId: editor, expected },
          ),
        ),
      );

      const won = results.filter((result) => result.status === 'fulfilled');
      const lost = results.filter((result) => result.status === 'rejected');
      const stored = await methods.getAgent({ id: 'agent_cas' }, {});
      expect(won).toHaveLength(1);
      expect(lost).toHaveLength(4);
      lost.forEach((result) =>
        expect((result as PromiseRejectedResult).reason).toBeInstanceOf(AgentPreconditionError),
      );
      expect(stored?.model).toBe((won[0] as PromiseFulfilledResult<IAgent>).value.model);
      expect(stored?.versions).toHaveLength(2);
    }
  });

  it('loses against an unconditional editor save that lands between read and write', async () => {
    for (let round = 0; round < 10; round++) {
      await Agent.deleteMany({});
      const { expected } = await seed();

      const [ours, editors] = await Promise.allSettled([
        methods.updateAgent(
          { id: 'agent_cas' },
          { provider: 'openAI', model: 'gpt-6-luna' },
          { updatingUserId: editor, expected },
        ),
        methods.updateAgent(
          { id: 'agent_cas' },
          { model: 'chosen-by-owner', model_parameters: { max_tokens: 2048 } },
          { updatingUserId: editor },
        ),
      ]);

      const stored = await methods.getAgent({ id: 'agent_cas' }, {});
      expect(editors.status).toBe('fulfilled');
      if (ours.status === 'fulfilled') {
        /** Ours landed first; the editor's unconditional save came after and is what stays. */
        expect(stored?.model).toBe('chosen-by-owner');
        expect(stored?.versions).toHaveLength(3);
      } else {
        expect(ours.reason).toBeInstanceOf(AgentPreconditionError);
        expect(stored?.model).toBe('chosen-by-owner');
        expect(stored?.versions).toHaveLength(2);
      }
      expect(stored?.model_parameters).toEqual({ max_tokens: 2048 });
    }
  });

  it('behaves exactly as before without a precondition', async () => {
    await seed();
    await methods.updateAgent({ id: 'agent_cas' }, { name: 'first' }, { updatingUserId: editor });

    const updated = await methods.updateAgent(
      { id: 'agent_cas' },
      { name: 'second' },
      { updatingUserId: editor },
    );

    expect(updated?.name).toBe('second');
    expect(updated?.versions).toHaveLength(3);
  });

  it('returns null for an agent of another tenant, without a precondition oracle', async () => {
    await tenantStorage.run({ tenantId: 'tenant-a' }, () => seed());
    const { expected } = await tenantStorage.run({ tenantId: 'tenant-a' }, () => read());

    const result = await tenantStorage.run({ tenantId: 'tenant-b' }, () =>
      methods.updateAgent(
        { id: 'agent_cas' },
        { model: 'gpt-6-luna' },
        { updatingUserId: editor, expected },
      ),
    );
    const stale = await tenantStorage.run({ tenantId: 'tenant-b' }, () =>
      methods.updateAgent(
        { id: 'agent_cas' },
        { model: 'gpt-6-luna' },
        { updatingUserId: editor, expected: { ...expected, version: 99 } },
      ),
    );

    expect(result).toBeNull();
    expect(stale).toBeNull();
    const stored = await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
      methods.getAgent({ id: 'agent_cas' }, {}),
    );
    expect(stored?.model).toBe('gpt-5.4-mini');
  });
});

describe('a delayed conditional write cannot undo later writes', () => {
  it('fails when it finally runs after a rollback restored the source', async () => {
    const { expected } = await seed();
    /** The first attempt is "lost" by the client and kept pending on the server side. */
    let releaseDelayed: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseDelayed = resolve;
    });
    const delayed = gate.then(() =>
      methods.updateAgent(
        { id: 'agent_cas' },
        { provider: 'openAI', model: 'gpt-6-luna' },
        { updatingUserId: editor, expected },
      ),
    );

    /** The client retries with the same read, verifies, then rolls back with a fresh read. */
    await methods.updateAgent(
      { id: 'agent_cas' },
      { provider: 'openAI', model: 'gpt-6-luna' },
      { updatingUserId: editor, expected },
    );
    const afterMigration = await read();
    await methods.updateAgent(
      { id: 'agent_cas' },
      { provider: 'openAI', model: 'gpt-5.4-mini' },
      { updatingUserId: editor, expected: afterMigration.expected },
    );
    releaseDelayed();
    const error = await rejection(delayed);

    const stored = await methods.getAgent({ id: 'agent_cas' }, {});
    expect(error).toBeInstanceOf(AgentPreconditionError);
    expect(stored?.model).toBe('gpt-5.4-mini');
    expect(stored?.versions?.map((v) => (v as { model?: string }).model)).toEqual([
      'gpt-5.4-mini',
      'gpt-6-luna',
      'gpt-5.4-mini',
    ]);
  });
});

describe('an agent deleted and recreated between the read and the write', () => {
  it('ends the conditional write instead of writing the new document unconditionally', async () => {
    const { expected } = await seed();
    const realFindOne = Agent.findOne.bind(Agent);
    /** The read inside `updateAgent` runs after the delete, and the agent is back before
     *  the write: the same id, a new document. */
    const findOne = jest.spyOn(Agent, 'findOne').mockImplementationOnce(((
      filter: Record<string, unknown>,
    ) =>
      (async () => {
        await Agent.deleteOne({ id: 'agent_cas' });
        const missing = await realFindOne(filter);
        await methods.createAgent({
          id: 'agent_cas',
          name: 'Recreated',
          author,
          provider: 'openAI',
          model: 'gpt-5.4-mini',
          model_parameters: { max_tokens: 4096 },
        });
        return missing;
      })()) as unknown as typeof Agent.findOne);

    let result: unknown;
    try {
      result = await methods.updateAgent(
        { id: 'agent_cas' },
        { provider: 'openAI', model: 'gpt-6-luna' },
        { updatingUserId: editor, expected },
      );
    } finally {
      findOne.mockRestore();
    }

    const stored = await methods.getAgent({ id: 'agent_cas' }, {});
    expect(result).toBeNull();
    expect(stored?.name).toBe('Recreated');
    expect(stored?.model).toBe('gpt-5.4-mini');
    expect(stored?.versions).toHaveLength(1);
  });
});
