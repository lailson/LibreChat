import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels } from '@librechat/data-schemas';
import {
  weekWindow,
  ViolationTypes,
  EModelEndpoint,
  classifyWeeklyModel,
} from 'librechat-data-provider';
import type { BalanceConfig, IBalance } from '@librechat/data-schemas';
import type { CheckBalanceDeps } from '~/middleware/checkBalance';
import type { ModelBoundAgent } from './reach';
import {
  checkBalance,
  checkReachableBars,
  weeklyChargeContext,
  InsufficientBalanceError,
  createBalanceReservations,
} from '~/middleware/checkBalance';
import { findMatchingPattern, matchModelName } from '~/utils/tokens';
import { collectReachableModels } from './reach';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { debug: jest.fn(), error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

const CHEAP = 'gpt-5.4-mini';
const PREMIUM = 'claude-opus-4.6';
/** A Bedrock id of Opus 4.6 that only the price table resolves to its priced key. */
const ALIAS = 'us.anthropic.claude-opus-4-6-v1:0';
const PRICED = 'claude-opus-4-6';

/** The three ways a turn reaches an agent other than the one the user chose. */
const paths: [string, () => (ModelBoundAgent | undefined)[]][] = [
  ['subagent', () => [{ model: CHEAP, subagentAgentConfigs: [{ model: PREMIUM }] }]],
  /** Handoff targets (edges) arrive as `agentConfigs` roots beside the primary. */
  ['handoff', () => [{ model: CHEAP }, { model_parameters: { model: PREMIUM } }]],
  /** Legacy chain members (`agent_ids`) are discovered into the same `agentConfigs`. */
  ['chain', () => [{ model: CHEAP }, { model: CHEAP }, { model: PREMIUM }]],
];

describe('collectReachableModels', () => {
  it.each(paths)('includes the premium model reached by %s', (_path, roots) => {
    expect(collectReachableModels(roots())).toContain(PREMIUM);
  });

  it('walks lazy, graph and graph-metadata subagents once each, cycles included', () => {
    const lazy: { model: string; lazySubagentConfigs: ModelBoundAgent[] } = {
      model: 'lazy-model',
      lazySubagentConfigs: [],
    };
    lazy.lazySubagentConfigs.push(lazy);
    const primary: ModelBoundAgent = {
      model: CHEAP,
      lazySubagentConfigs: [lazy],
      subagentGraphConfigs: [{ memberConfigs: [{ model: 'graph-model' }] }],
      subagentGraphMemberMetadata: [{ model: 'metadata-model' }, { model: CHEAP }],
    };

    expect(collectReachableModels([primary, undefined, null]).sort()).toEqual(
      ['graph-model', 'lazy-model', 'metadata-model', CHEAP].sort(),
    );
  });
});

describe('checkReachableBars', () => {
  let mongoServer: MongoMemoryServer;
  let Balance: mongoose.Model<IBalance>;
  let methods: ReturnType<typeof createMethods>;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    createModels(mongoose);
    Balance = mongoose.models.Balance as mongoose.Model<IBalance>;
    /** The model matchers the app injects, so `getValueKey` resolves aliases as in production. */
    methods = createMethods(mongoose, {
      matchModelName: (model: string, endpoint?: string) =>
        matchModelName(model, endpoint as EModelEndpoint),
      findMatchingPattern: (
        model: string,
        values: Record<string, number | Record<string, number>>,
      ) =>
        findMatchingPattern(model, values as Parameters<typeof findMatchingPattern>[1]) ??
        undefined,
    });
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  beforeEach(async () => {
    await mongoose.connection.dropDatabase();
  });

  const weekly = (premium: number): BalanceConfig => ({
    enabled: true,
    weekly: { enabled: true, general: 1000, premium, premiumModels: [PREMIUM] },
  });

  const realDeps = (balanceConfig?: BalanceConfig): CheckBalanceDeps => ({
    getMultiplier: () => 1,
    reserveBalance: jest.fn(methods.reserveBalance),
    renewBalanceReservation: methods.renewBalanceReservation,
    releaseBalanceReservation: methods.releaseBalanceReservation,
    logViolation: jest.fn().mockResolvedValue(undefined),
    balanceConfig,
  });

  /** Admits a turn the way `BaseClient` does: the primary's bar, then every reachable bar. */
  const admitTurn = async (
    user: string,
    roots: (ModelBoundAgent | undefined)[],
    deps: CheckBalanceDeps,
    primaryModel = CHEAP,
  ) => {
    const reservations = createBalanceReservations();
    const txData = { user, amount: 10, model: primaryModel };
    try {
      const primary = await reservations.track(checkBalance({ txData }, deps));
      const extra = await checkReachableBars(
        { txData, models: collectReachableModels(roots) },
        { ...deps, priceKey: methods.getValueKey },
        reservations,
      );
      const charge = weeklyChargeContext(deps.balanceConfig, primary, extra);
      return { reservations, charge, error: undefined };
    } catch (error) {
      await reservations.release();
      return { reservations, charge: undefined, error };
    }
  };

  const held = async (user: string) =>
    (await Balance.findOne({ user }).select('+reservations').lean())?.reservations ?? [];

  it.each(paths)(
    'refuses a cheap turn whose %s reaches an exhausted premium bar, naming it as connected',
    async (_path, roots) => {
      const user = new mongoose.Types.ObjectId().toString();
      await Balance.create({ user, tokenCredits: 0 });
      const deps = realDeps(weekly(0));

      const { error } = await admitTurn(user, roots(), deps);

      expect(error).toBeInstanceOf(InsufficientBalanceError);
      const { resetsAt } = weekWindow(new Date(), 'America/Fortaleza', 6, 0);
      expect((error as InsufficientBalanceError).details).toEqual({
        type: ViolationTypes.TOKEN_BALANCE,
        weekly: {
          bar: 'premium',
          resetsAt: resetsAt.toISOString(),
          timezone: 'America/Fortaleza',
          connected: true,
        },
      });
      /** The primary's general hold is released with the refused turn. */
      expect(await held(user)).toEqual([]);
    },
  );

  it.each(paths)(
    'admits a %s turn while the premium bar has room and holds both bars',
    async (_path, roots) => {
      const user = new mongoose.Types.ObjectId().toString();
      await Balance.create({ user, tokenCredits: 0 });

      const { reservations, error } = await admitTurn(user, roots(), realDeps(weekly(50)));

      expect(error).toBeUndefined();
      expect((await held(user)).map((hold) => hold.weekly?.bar).sort()).toEqual([
        'general',
        'premium',
      ]);
      await reservations.release();
      expect(await held(user)).toEqual([]);
    },
  );

  it('admits each extra bar once, however many models share it', async () => {
    const user = new mongoose.Types.ObjectId().toString();
    await Balance.create({ user, tokenCredits: 0 });
    const deps = realDeps(weekly(50));
    const roots = [
      { model: CHEAP, subagentAgentConfigs: [{ model: PREMIUM }, { model: 'other-cheap' }] },
      { model: `anthropic/${PREMIUM}` },
    ];

    const { reservations, error } = await admitTurn(user, roots, deps);

    expect(error).toBeUndefined();
    expect(deps.reserveBalance).toHaveBeenCalledTimes(2);
    await reservations.release();
  });

  it('classifies a model alias with the store price key, as settlement does', async () => {
    const user = new mongoose.Types.ObjectId().toString();
    await Balance.create({ user, tokenCredits: 0 });
    const deps = realDeps({
      enabled: true,
      weekly: { enabled: true, general: 1000, premium: 0, premiumModels: [PRICED] },
    });
    /** The test discriminates: only the store's price key makes the alias premium. */
    expect(classifyWeeklyModel(ALIAS, [PRICED])).toBe('general');
    expect(classifyWeeklyModel(ALIAS, [PRICED], methods.getValueKey)).toBe('premium');

    const { error } = await admitTurn(user, [{ model: ALIAS }], deps);

    expect(error).toBeInstanceOf(InsufficientBalanceError);
    expect((error as InsufficientBalanceError).details).toMatchObject({
      weekly: { bar: 'premium', connected: true },
    });
  });

  it('settles each bar against its own hold, so the credits held for it are spent', async () => {
    const user = new mongoose.Types.ObjectId().toString();
    await Balance.create({ user, tokenCredits: 10 });
    const config: BalanceConfig = {
      enabled: true,
      weekly: { enabled: true, general: 0, premium: 1000, premiumModels: [PREMIUM] },
    };
    /** A premium primary whose subagent is general: its general bar is exhausted, so the
     *  general admission holds the 10 credits. */
    const { reservations, charge, error } = await admitTurn(
      user,
      [{ model: PREMIUM, subagentAgentConfigs: [{ model: CHEAP }] }],
      realDeps(config),
      PREMIUM,
    );
    expect(error).toBeUndefined();

    await methods.updateBalance({
      user,
      incrementValue: -10,
      weekly: { ...charge!, model: CHEAP },
    });
    await reservations.release();

    const record = await Balance.findOne({ user }).select('+weekly +reservations').lean();
    expect(record?.tokenCredits).toBe(0);
    expect(record?.weekly?.used.general).toBe(0);
    expect(record?.reservations ?? []).toEqual([]);
  });

  it('changes nothing when the weekly limit is off', async () => {
    const user = new mongoose.Types.ObjectId().toString();
    await Balance.create({ user, tokenCredits: 1000 });
    const deps = realDeps({ enabled: true });

    const { reservations, error } = await admitTurn(user, paths[0][1](), deps);

    expect(error).toBeUndefined();
    /** Only the primary admission reserves: credits are one pool, already admitted. */
    expect(deps.reserveBalance).toHaveBeenCalledTimes(1);
    await reservations.release();
  });
});
