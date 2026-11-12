import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { AIMessage, HumanMessage } from '@langchain/core/messages';
import { createMethods, createModels, logger } from '@librechat/data-schemas';
import type { AppConfig, IBalance } from '@librechat/data-schemas';
import type { AgentRunBillingDb } from './balance';
import { AgentRunBalanceRefusal, createAgentRunBilling, estimatePromptTokens } from './balance';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { debug: jest.fn(), error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

const prompt = [{ role: 'user', content: 'Summarize the quarterly report in three bullets.' }];

describe('estimatePromptTokens', () => {
  const estimate = (messages: ReadonlyArray<object>) => estimatePromptTokens({ messages });

  it('counts stored history by its content, not by the text copy, ids and flags beside it', () => {
    const submitted = [{ role: 'assistant', content: 'The report shows growth in every region.' }];
    const stored = [
      {
        ...submitted[0],
        text: 'The report shows growth in every region.',
        messageId: 'a2c1f7e0-0d55-4a39-9c1c-6c6a2b8f0e11',
        isCreatedByUser: false,
      },
    ];

    expect(estimate(stored)).toBe(estimate(submitted));
    expect(estimate([{ role: 'user', text: prompt[0].content }])).toBe(estimate(prompt));
  });

  it('counts a formatted LangChain message once, not again through its kwargs', () => {
    const formatted = [new HumanMessage(prompt[0].content)];

    expect(estimate(formatted)).toBe(estimate([{ content: prompt[0].content }]));
  });

  it('counts tool calls in the OpenAI and the LangChain shape', () => {
    const args = { query: 'quarterly revenue by region and segment', limit: 50 };
    const bare = estimate([{ role: 'assistant', content: '' }]);
    const openai = estimate([
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'search_reports', arguments: JSON.stringify(args) },
          },
        ],
      },
    ]);
    const langchain = estimate([
      new AIMessage({
        content: '',
        tool_calls: [{ id: 'call_1', name: 'search_reports', args, type: 'tool_call' }],
      }),
    ]);

    expect(openai).toBeGreaterThan(bare + 10);
    expect(langchain).toBeGreaterThan(bare + 10);
  });

  it('adds the agent instructions, their applied context and the tool definitions', () => {
    const messagesOnly = estimatePromptTokens({ messages: prompt });
    const withAgent = estimatePromptTokens({
      messages: prompt,
      agent: {
        instructions: 'You are the finance team assistant. Answer in Portuguese.',
        additional_instructions: 'Memory: the user prefers tables.\n\nFile: q3-report.pdf',
        toolDefinitions: [
          {
            name: 'search_reports',
            description: 'Search the finance reports archive.',
            parameters: { type: 'object', properties: { query: { type: 'string' } } },
          },
        ],
      },
    });

    expect(withAgent).toBeGreaterThan(messagesOnly + 30);
  });
});

describe('createAgentRunBilling', () => {
  let mongoServer: MongoMemoryServer;
  let Balance: mongoose.Model<IBalance>;
  let Transaction: mongoose.Model<{ user: string; context?: string; tokenType?: string }>;
  let methods: ReturnType<typeof createMethods>;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    createModels(mongoose);
    Balance = mongoose.models.Balance as mongoose.Model<IBalance>;
    Transaction = mongoose.models.Transaction as typeof Transaction;
    methods = createMethods(mongoose);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    await mongoose.connection.dropDatabase();
  });

  const newUser = () => new mongoose.Types.ObjectId().toString();
  const appConfig = (enabled = true) => ({ balance: { enabled } }) as unknown as AppConfig;
  const admission = { model: 'gpt-4o', messages: prompt };

  const billingFor = (
    user: string,
    {
      enabled = true,
      db = {},
      controller = new AbortController(),
    }: { enabled?: boolean; db?: Partial<AgentRunBillingDb>; controller?: AbortController } = {},
  ) => {
    const writes: Promise<unknown>[] = [];
    const store = {
      ...methods,
      findBalanceByUser: jest.fn(methods.findBalanceByUser),
      reserveBalance: jest.fn(methods.reserveBalance),
      ...db,
    } as unknown as AgentRunBillingDb & { findBalanceByUser: jest.Mock; reserveBalance: jest.Mock };
    const billing = createAgentRunBilling({
      user,
      appConfig: appConfig(enabled),
      db: store,
      signal: controller.signal,
      track: (write) => {
        writes.push(write);
        return write;
      },
    });
    return { billing, store, writes, controller };
  };

  const heldCredits = async (user: string) => {
    const record = await Balance.findOne({ user }).select('+reservedCredits').lean();
    return record?.reservedCredits ?? 0;
  };

  const usage = (collectedUsage: object[] = []) => ({
    collectedUsage: collectedUsage as never[],
    conversationId: 'conversation-1',
    messageId: 'chatcmpl-1',
    model: 'gpt-4o',
  });

  describe('precheck', () => {
    it.each([
      ['a negative balance', -500, 0],
      ['credits other runs hold beyond the balance', 1_000, 1_500],
    ])('refuses %s', async (_case, credits, held) => {
      const user = newUser();
      await Balance.create({ user, tokenCredits: credits });
      if (held > 0) {
        await Balance.updateOne(
          { user },
          {
            $push: {
              reservations: { id: 'other', amount: held, expiresAt: new Date(Date.now() + 60_000) },
            },
            $inc: { reservedCredits: held },
          },
        );
      }

      await expect(billingFor(user).billing.precheck()).rejects.toBeInstanceOf(
        AgentRunBalanceRefusal,
      );
      expect(logger.warn).toHaveBeenCalledWith(
        '[AgentRunBilling] Refused a run the balance cannot cover',
        expect.objectContaining({ user }),
      );
    });

    it('lets an exactly exhausted balance through to admission, which prices the run', async () => {
      const user = newUser();
      await Balance.create({ user, tokenCredits: 0 });
      const { billing } = billingFor(user);

      await expect(billing.precheck()).resolves.toBeUndefined();
      await expect(billing.admit(admission)).rejects.toBeInstanceOf(AgentRunBalanceRefusal);
    });

    it('lets a due refill and a record not created yet through', async () => {
      const refilled = newUser();
      await Balance.create({
        user: refilled,
        tokenCredits: -10,
        autoRefillEnabled: true,
        refillAmount: 5_000,
        refillIntervalValue: 1,
        refillIntervalUnit: 'days',
        lastRefill: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      });

      await expect(billingFor(refilled).billing.precheck()).resolves.toBeUndefined();
      await expect(billingFor(newUser()).billing.precheck()).resolves.toBeUndefined();
    });

    it('reads the balance once, when the billing is built, not again when awaited', async () => {
      const { billing, store } = billingFor(newUser());

      expect(store.findBalanceByUser).toHaveBeenCalledTimes(1);
      await billing.precheck();
      expect(store.findBalanceByUser).toHaveBeenCalledTimes(1);
    });

    it('throws a failed read instead of refusing', async () => {
      const { billing } = billingFor(newUser(), {
        db: { findBalanceByUser: jest.fn().mockRejectedValue(new Error('connection reset')) },
      });

      await expect(billing.precheck()).rejects.toThrow('connection reset');
    });
  });

  describe('admission and usage', () => {
    it('holds a funded run until its usage is recorded, then releases it', async () => {
      const user = newUser();
      await Balance.create({ user, tokenCredits: 10_000_000 });
      const { billing, store } = billingFor(user);

      await billing.admit(admission);
      const { amount } = store.reserveBalance.mock.calls[0][0];
      expect(await heldCredits(user)).toBe(amount);

      await billing.run(async () => 'done', usage([{ input_tokens: 100, output_tokens: 50 }]));
      await billing.release();

      expect(await heldCredits(user)).toBe(0);
      const record = await Balance.findOne({ user }).lean();
      expect(record?.tokenCredits).toBeLessThan(10_000_000);
      expect(await Transaction.countDocuments({ user, context: 'message' })).toBeGreaterThan(0);
    });

    it('refuses an admission the balance cannot cover and holds nothing', async () => {
      const user = newUser();
      await Balance.create({ user, tokenCredits: 1 });
      const { billing } = billingFor(user);

      await expect(billing.admit(admission)).rejects.toMatchObject({
        status: 402,
        code: 'insufficient_quota',
        message: 'Insufficient balance to run this agent.',
      });
      expect(await heldCredits(user)).toBe(0);
    });

    it('records the usage of a run whose provider failed, and rethrows', async () => {
      const user = newUser();
      await Balance.create({ user, tokenCredits: 10_000_000 });
      const { billing, writes } = billingFor(user);
      await billing.admit(admission);

      await expect(
        billing.run(
          async () => {
            throw new Error('provider failed');
          },
          usage([{ input_tokens: 100, output_tokens: 50 }]),
        ),
      ).rejects.toThrow('provider failed');
      await Promise.all(writes);

      expect(await Transaction.countDocuments({ user, context: 'message' })).toBeGreaterThan(0);
    });

    it('bills an aborted call that reported no usage by text count, as abort', async () => {
      const user = newUser();
      await Balance.create({ user, tokenCredits: 10_000_000 });
      const { billing, writes, controller } = billingFor(user);
      await billing.admit(admission);
      const delta = { handle: jest.fn() };
      const handlers = billing.meter({ on_message_delta: delta });

      await expect(
        billing.run(async () => {
          handlers.on_message_delta.handle('on_message_delta', {
            delta: { content: [{ type: 'text', text: 'Revenue grew in every region, led by' }] },
          });
          controller.abort();
          throw new Error('aborted');
        }, usage()),
      ).rejects.toThrow('aborted');
      await Promise.all(writes);

      expect(delta.handle).toHaveBeenCalledTimes(1);
      const rows = await Transaction.find({ user }).lean();
      expect(rows.map((row) => [row.context, row.tokenType]).sort()).toEqual([
        ['abort', 'completion'],
        ['abort', 'prompt'],
      ]);
    });

    it('does not add the text-count charge once the provider reported usage', async () => {
      const user = newUser();
      await Balance.create({ user, tokenCredits: 10_000_000 });
      const { billing, writes } = billingFor(user);
      await billing.admit(admission);
      const handlers = billing.meter({});

      await billing.run(
        async () => {
          handlers.on_message_delta.handle('on_message_delta', {
            delta: { content: [{ type: 'text', text: 'Revenue grew.' }] },
          });
        },
        usage([{ input_tokens: 100, output_tokens: 50 }]),
      );
      await Promise.all(writes);

      const rows = await Transaction.find({ user }).lean();
      expect(rows.every((row) => row.context === 'message')).toBe(true);
    });

    it('records usage without reading or reserving when balance is off', async () => {
      const user = newUser();
      const { billing, store, writes } = billingFor(user, { enabled: false });

      await billing.precheck();
      await billing.admit(admission);
      await billing.run(async () => 'done', usage([{ input_tokens: 100, output_tokens: 50 }]));
      await Promise.all(writes);

      expect(store.findBalanceByUser).not.toHaveBeenCalled();
      expect(store.reserveBalance).not.toHaveBeenCalled();
      expect(await Transaction.countDocuments({ user })).toBeGreaterThan(0);
    });
  });
});
