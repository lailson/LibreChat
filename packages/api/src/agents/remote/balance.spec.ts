import mongoose from 'mongoose';
import { ViolationTypes } from 'librechat-data-provider';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels } from '@librechat/data-schemas';
import type { IBalance } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { CheckBalanceDeps } from '~/middleware/checkBalance';
import type { ServerRequest } from '~/types/http';
import { createBalanceReservations } from '~/middleware/checkBalance';
import { admitAgentRunBalance } from './balance';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { debug: jest.fn(), error: jest.fn(), warn: jest.fn() },
}));

describe('admitAgentRunBalance', () => {
  let mongoServer: MongoMemoryServer;
  let Balance: mongoose.Model<IBalance>;
  let methods: ReturnType<typeof createMethods>;

  const req = { user: { id: 'user-1' } } as ServerRequest;
  const res = {} as Response;
  const messages = [{ role: 'user', content: 'Summarize the quarterly report in three bullets.' }];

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
    await mongoose.connection.dropDatabase();
  });

  const deps = (overrides: Partial<CheckBalanceDeps> = {}) => ({
    getMultiplier: methods.getMultiplier,
    reserveBalance: jest.fn(methods.reserveBalance),
    renewBalanceReservation: methods.renewBalanceReservation,
    releaseBalanceReservation: methods.releaseBalanceReservation,
    logViolation: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  });

  const admit = (
    user: string,
    balanceConfig: { enabled?: boolean } | null,
    runDeps: ReturnType<typeof deps>,
    reservations = createBalanceReservations(),
  ) =>
    admitAgentRunBalance(
      { req, res, user, balanceConfig, model: 'gpt-4o', messages, reservations },
      runDeps,
    );

  const heldCredits = async (user: string) => {
    const record = await Balance.findOne({ user }).select('+reservedCredits').lean();
    return record?.reservedCredits ?? 0;
  };

  it('admits a funded run and holds its prompt cost until released', async () => {
    const user = new mongoose.Types.ObjectId().toString();
    await Balance.create({ user, tokenCredits: 1_000_000 });
    const runDeps = deps();
    const reservations = createBalanceReservations();

    const admission = await admit(user, { enabled: true }, runDeps, reservations);

    expect(admission).toEqual({ ok: true });
    const { amount } = (runDeps.reserveBalance as jest.Mock).mock.calls[0][0];
    expect(amount).toBeGreaterThan(0);
    expect(await heldCredits(user)).toBe(amount);

    await reservations.release();
    expect(await heldCredits(user)).toBe(0);
  });

  it.each([
    ['an exhausted', 0],
    ['a negative', -500],
  ])('refuses %s balance with insufficient_quota and holds nothing', async (_case, credits) => {
    const user = new mongoose.Types.ObjectId().toString();
    await Balance.create({ user, tokenCredits: credits });
    const runDeps = deps();

    const admission = await admit(user, { enabled: true }, runDeps);

    expect(admission).toEqual({
      ok: false,
      error: { code: 'insufficient_quota', message: 'Insufficient balance to run this agent.' },
    });
    expect(runDeps.logViolation).toHaveBeenCalledWith(
      req,
      res,
      ViolationTypes.TOKEN_BALANCE,
      expect.objectContaining({ type: ViolationTypes.TOKEN_BALANCE, balance: 0 }),
      0,
    );
    expect(await heldCredits(user)).toBe(0);
    const record = await Balance.findOne({ user }).lean();
    expect(record?.tokenCredits).toBe(credits);
  });

  it.each([
    ['disabled', { enabled: false }],
    ['absent', null],
  ])('admits without touching the balance when balance is %s', async (_case, balanceConfig) => {
    const user = new mongoose.Types.ObjectId().toString();
    const runDeps = deps();

    expect(await admit(user, balanceConfig, runDeps)).toEqual({ ok: true });
    expect(runDeps.reserveBalance).not.toHaveBeenCalled();
    expect(await Balance.countDocuments({ user })).toBe(0);
  });

  it('throws a failed balance read instead of reporting it as a refusal', async () => {
    const runDeps = deps({
      reserveBalance: jest.fn().mockRejectedValue(new Error('connection reset')),
    });

    await expect(
      admit(new mongoose.Types.ObjectId().toString(), { enabled: true }, runDeps),
    ).rejects.toThrow('connection reset');
    expect(runDeps.logViolation).not.toHaveBeenCalled();
  });
});
