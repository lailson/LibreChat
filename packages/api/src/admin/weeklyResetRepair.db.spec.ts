/**
 * The repair job wired to the real data-schemas method, real `runAsSystem` and a real in-memory
 * Mongo: the job runs as system, yet each ledger row lands in its balance's tenant.
 */
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { weeklyBalanceSchema } from 'librechat-data-provider';
import { createMethods, createModels, runAsSystem, tenantStorage } from '@librechat/data-schemas';
import { startWeeklyResetRepair } from './weeklyResetRepair';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const TENANT = 'tenant-a';
const policy = weeklyBalanceSchema.parse({ enabled: true, general: 100, premium: 50 });
const logger = { info: jest.fn(), error: jest.fn() };
let mongo: MongoMemoryServer;
let methods: ReturnType<typeof createMethods>;

const inTenant = <T>(fn: () => Promise<T>): Promise<T> =>
  tenantStorage.run({ tenantId: TENANT }, async () => fn());

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  methods = createMethods(mongoose, { weekly: { resolvePolicy: async () => policy } });
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

it('repairs a lost reset ledger row in the tenant of its balance', async () => {
  const user = new mongoose.Types.ObjectId().toString();
  await runAsSystem(async () => {
    await mongoose.models.User.create({ _id: user, email: `${user}@t.test`, tenantId: TENANT });
    await mongoose.models.Balance.create({ user, tokenCredits: 0, tenantId: TENANT });
  });
  await inTenant(() => methods.updateBalance({ user, incrementValue: -9, weekly: { policy } }));
  const spy = jest
    .spyOn(mongoose.models.Transaction, 'updateOne')
    .mockRejectedValue(new Error('ledger down'));
  const reset = await inTenant(() =>
    methods.resetWindow({
      user,
      bar: 'general',
      reason: 'approved',
      actor: 'a',
      operationId: 'op',
    }),
  );
  spy.mockRestore();
  expect(reset).toMatchObject({ ok: true, value: { applied: true } });

  const timer = startWeeklyResetRepair(
    { enabled: true },
    {
      repairWeeklyResetTransactions: methods.repairWeeklyResetTransactions,
      runAsSystem,
      isLeader: async () => true,
      logger,
    },
  );
  clearInterval(timer!);
  await new Promise<void>((resolve) => {
    const check = async () => {
      const row = await runAsSystem(async () =>
        mongoose.models.Transaction.findOne({ user, 'weeklyReset.pending': { $ne: true } })
          .select('+weeklyReset')
          .lean<{ tenantId?: string; weeklyReset?: { operationId?: string } }>(),
      );
      if (row?.weeklyReset?.operationId) {
        expect(row.tenantId).toBe(TENANT);
        resolve();
        return;
      }
      setTimeout(check, 20);
    };
    void check();
  });
  expect(await inTenant(() => methods.getWeeklyReset({ user, operationId: 'op' }))).toEqual(
    reset.ok && reset.value,
  );
  expect(logger.error).not.toHaveBeenCalled();
});
