import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels, logger } from '@librechat/data-schemas';
import type { IBalance } from '@librechat/data-schemas';
import type { AgentRunBalanceDeps } from './balance';
import { AgentRunBalanceRefusal, createAgentRunBalance, estimatePromptTokens } from './balance';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { debug: jest.fn(), error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

const prompt = [{ role: 'user', content: 'Summarize the quarterly report in three bullets.' }];

describe('estimatePromptTokens', () => {
  it('counts stored history by its content, not by the text copy, ids and flags beside it', () => {
    const submitted = [{ role: 'assistant', content: 'The report shows growth in every region.' }];
    const stored = [
      {
        ...submitted[0],
        text: 'The report shows growth in every region.',
        messageId: 'a2c1f7e0-0d55-4a39-9c1c-6c6a2b8f0e11',
        isCreatedByUser: false,
        isUserSubmitted: false,
      },
    ];

    expect(estimatePromptTokens(stored)).toBe(estimatePromptTokens(submitted));
  });

  it('falls back to the text of a stored message without content', () => {
    const asText = [{ role: 'user', text: 'Summarize the quarterly report in three bullets.' }];

    expect(estimatePromptTokens(asText)).toBe(estimatePromptTokens(prompt));
  });

  it('counts the name and arguments of OpenAI tool calls', () => {
    const call = (args: string) => [
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'call_1', type: 'function', function: { name: 'search_reports', arguments: args } },
        ],
      },
    ];
    const short = estimatePromptTokens(call('{}'));
    const long = estimatePromptTokens(
      call(JSON.stringify({ query: 'quarterly revenue by region and segment', limit: 50 })),
    );

    expect(short).toBeGreaterThan(estimatePromptTokens([{ role: 'assistant', content: '' }]));
    expect(long).toBeGreaterThan(short + 10);
  });
});

describe('createAgentRunBalance', () => {
  let mongoServer: MongoMemoryServer;
  let Balance: mongoose.Model<IBalance>;
  let methods: ReturnType<typeof createMethods>;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    createModels(mongoose);
    Balance = mongoose.models.Balance as mongoose.Model<IBalance>;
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

  const deps = (overrides: Partial<AgentRunBalanceDeps> = {}): AgentRunBalanceDeps => ({
    findBalanceByUser: jest.fn(methods.findBalanceByUser),
    getMultiplier: methods.getMultiplier,
    reserveBalance: jest.fn(methods.reserveBalance),
    renewBalanceReservation: methods.renewBalanceReservation,
    releaseBalanceReservation: methods.releaseBalanceReservation,
    ...overrides,
  });

  const newUser = () => new mongoose.Types.ObjectId().toString();

  const heldCredits = async (user: string) => {
    const record = await Balance.findOne({ user }).select('+reservedCredits').lean();
    return record?.reservedCredits ?? 0;
  };

  const runBalance = (user: string, runDeps: AgentRunBalanceDeps, enabled = true) =>
    createAgentRunBalance({ user, config: { enabled }, deps: runDeps });

  const admission = { model: 'gpt-4o', messages: prompt };

  it('holds a funded run until its usage write settles, then releases it', async () => {
    const user = newUser();
    await Balance.create({ user, tokenCredits: 1_000_000 });
    const runDeps = deps();
    const balance = runBalance(user, runDeps);

    await balance.precheck();
    await balance.admit(admission);
    const { amount } = (runDeps.reserveBalance as jest.Mock).mock.calls[0][0];
    expect(amount).toBeGreaterThan(0);
    expect(await heldCredits(user)).toBe(amount);

    let recordUsage: () => void = () => undefined;
    balance.hold(new Promise<void>((resolve) => (recordUsage = resolve)));
    const released = balance.release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await heldCredits(user)).toBe(amount);

    recordUsage();
    await released;
    expect(await heldCredits(user)).toBe(0);
  });

  it.each([
    ['an exhausted', 0],
    ['a negative', -500],
  ])('refuses %s balance on the read-only precheck', async (_case, credits) => {
    const user = newUser();
    await Balance.create({ user, tokenCredits: credits });
    const runDeps = deps();

    await expect(runBalance(user, runDeps).precheck()).rejects.toBeInstanceOf(
      AgentRunBalanceRefusal,
    );
    expect(runDeps.reserveBalance).not.toHaveBeenCalled();
    expect((await Balance.findOne({ user }).lean())?.tokenCredits).toBe(credits);
  });

  it('counts credits other in-flight runs hold against the precheck', async () => {
    const user = newUser();
    await Balance.create({ user, tokenCredits: 1_000 });
    await methods.reserveBalance({
      user,
      reservationId: 'other-run',
      amount: 1_000,
      expiresAt: new Date(Date.now() + 60_000),
    });

    await expect(runBalance(user, deps()).precheck()).rejects.toBeInstanceOf(
      AgentRunBalanceRefusal,
    );
  });

  it('lets the precheck through when a refill is due or the record does not exist yet', async () => {
    const refilled = newUser();
    await Balance.create({
      user: refilled,
      tokenCredits: 0,
      autoRefillEnabled: true,
      refillAmount: 5_000,
      refillIntervalValue: 1,
      refillIntervalUnit: 'days',
      lastRefill: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
    });

    await expect(runBalance(refilled, deps()).precheck()).resolves.toBeUndefined();
    await expect(runBalance(newUser(), deps()).precheck()).resolves.toBeUndefined();
  });

  it('refuses an admission the balance cannot cover, holds nothing and records no violation', async () => {
    const user = newUser();
    await Balance.create({ user, tokenCredits: 1 });
    const balance = runBalance(user, deps());

    await expect(balance.admit(admission)).rejects.toMatchObject({
      status: 402,
      code: 'insufficient_quota',
      message: 'Insufficient balance to run this agent.',
    });
    expect(await heldCredits(user)).toBe(0);
    expect(logger.warn).toHaveBeenCalledWith(
      '[AgentRunBalance] Refused a run the balance cannot cover',
      expect.objectContaining({ user }),
    );
  });

  it.each([
    ['disabled', false],
    ['absent', undefined],
  ])('admits without reading the store when balance is %s', async (_case, enabled) => {
    const user = newUser();
    const runDeps = deps();
    const balance = createAgentRunBalance({
      user,
      config: enabled == null ? null : { enabled },
      deps: runDeps,
    });

    await balance.precheck();
    await balance.admit(admission);
    await balance.release();

    expect(runDeps.findBalanceByUser).not.toHaveBeenCalled();
    expect(runDeps.reserveBalance).not.toHaveBeenCalled();
    expect(await Balance.countDocuments({ user })).toBe(0);
  });

  it('throws a failed balance read instead of reporting it as a refusal', async () => {
    const balance = runBalance(
      newUser(),
      deps({
        findBalanceByUser: jest.fn().mockRejectedValue(new Error('connection reset')),
        reserveBalance: jest.fn().mockRejectedValue(new Error('connection reset')),
      }),
    );

    await expect(balance.precheck()).rejects.toThrow('connection reset');
    await expect(balance.admit(admission)).rejects.toThrow('connection reset');
  });
});
