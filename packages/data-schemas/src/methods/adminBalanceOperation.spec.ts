/**
 * Runs on a standalone MongoMemoryServer on purpose: production Mongo has no replica set, so
 * nothing here may lean on multi-document transactions. Every guarantee under test comes from
 * single-document updates on the balance plus the `adminOps` marker.
 */
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { AdminBalanceAdjustmentInput, IAdminBalanceOperation, IBalance } from '~/types';
import type { ITransaction } from '~/schema/transaction';
import {
  createAdminBalanceOperationMethods,
  adminBalanceRequestHash,
} from './adminBalanceOperation';
import { matchModelName, findMatchingPattern } from './test-helpers';
import { createTransactionMethods } from './transaction';
import { tenantStorage } from '~/config/tenantContext';
import { createTxMethods } from './tx';
import { createModels } from '~/models';

jest.mock('~/config/winston', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));

let mongoServer: InstanceType<typeof MongoMemoryServer>;
let Balance: mongoose.Model<IBalance>;
let Operation: mongoose.Model<IAdminBalanceOperation>;
let Transaction: mongoose.Model<ITransaction>;
let methods: ReturnType<typeof createAdminBalanceOperationMethods>;
let transactionMethods: ReturnType<typeof createTransactionMethods>;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  const models = createModels(mongoose);
  Object.assign(mongoose.models, models);
  Balance = mongoose.models.Balance;
  Operation = mongoose.models.AdminBalanceOperation;
  Transaction = mongoose.models.Transaction;
  await mongoose.connect(mongoServer.getUri());
  await Operation.syncIndexes();

  const txMethods = createTxMethods(mongoose, { matchModelName, findMatchingPattern });
  transactionMethods = createTransactionMethods(mongoose, {
    getMultiplier: txMethods.getMultiplier,
    getCacheMultiplier: txMethods.getCacheMultiplier,
  });
  methods = createAdminBalanceOperationMethods(mongoose);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  jest.restoreAllMocks();
  await Promise.all([Balance.deleteMany({}), Operation.deleteMany({}), Transaction.deleteMany({})]);
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function newUserId(): string {
  return new mongoose.Types.ObjectId().toString();
}

function input(
  userId: string,
  deltaCredits: number,
  over: Partial<AdminBalanceAdjustmentInput> = {},
): AdminBalanceAdjustmentInput {
  return {
    operationId: randomUUID(),
    userId,
    userEmail: 'cliente@teste.local',
    deltaCredits,
    reason: 'manual adjustment for test',
    actor: { email: 'operador@capybaralabs.com.br', name: 'Operador' },
    requestedBy: 'service-account',
    ...over,
  };
}

async function credits(userId: string): Promise<number | null | undefined> {
  const doc = await Balance.findOne({ user: userId }).sort({ _id: 1 }).lean<IBalance>();
  return doc?.tokenCredits;
}

async function markers(userId: string) {
  const doc = await Balance.findOne({ user: userId })
    .sort({ _id: 1 })
    .select('+adminOps')
    .lean<IBalance>();
  return doc?.adminOps ?? [];
}

describe('applyAdminBalanceAdjustment', () => {
  it('applies a credit once and records exactly one admin ledger row', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 1000 });

    const result = await methods.applyAdminBalanceAdjustment(input(userId, 500));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.replayed).toBe(false);
    expect(result.receipt).toMatchObject({
      state: 'applied',
      deltaCredits: 500,
      balanceBefore: 1000,
      balanceAfter: 1500,
      ledgerRecorded: true,
      rejectCode: null,
    });
    expect(await credits(userId)).toBe(1500);

    const rows = await Transaction.find({ user: userId }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]._id.toString()).toBe(result.receipt.transactionId);
    expect(rows[0]).toMatchObject({
      tokenType: 'credits',
      context: 'admin',
      rawAmount: 500,
      rate: 1,
      tokenValue: 500,
    });
  });

  it('a repeated request returns the stored receipt and moves nothing', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 1000 });
    const request = input(userId, 250);

    const first = await methods.applyAdminBalanceAdjustment(request);
    const second = await methods.applyAdminBalanceAdjustment({
      ...request,
      actor: { email: 'outro@capybaralabs.com.br' },
    });

    expect(second).toEqual({
      ok: true,
      receipt: (first as { receipt: unknown }).receipt,
      replayed: true,
    });
    expect(await credits(userId)).toBe(1250);
    expect(await Transaction.countDocuments({ user: userId })).toBe(1);
  });

  it('the same id with another delta, reason or user is a conflict', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 1000 });
    const request = input(userId, 100);
    await methods.applyAdminBalanceAdjustment(request);

    const otherUser = newUserId();
    await Balance.create({ user: otherUser, tokenCredits: 1000 });

    for (const changed of [
      { ...request, deltaCredits: 200 },
      { ...request, reason: 'a different reason' },
      { ...request, userId: otherUser },
    ]) {
      expect(await methods.applyAdminBalanceAdjustment(changed)).toEqual({
        ok: false,
        code: 'OPERATION_CONFLICT',
      });
    }
    expect(await credits(userId)).toBe(1100);
    expect(await credits(otherUser)).toBe(1000);
  });

  describe('lost acknowledgement', () => {
    function loseAcknowledgementOnce() {
      const original = Balance.updateOne.bind(Balance);
      return jest.spyOn(Balance, 'updateOne').mockImplementationOnce(((
        ...args: Parameters<typeof Balance.updateOne>
      ) =>
        original(...args).then(() => {
          throw new Error('connection reset after write');
        })) as unknown as typeof Balance.updateOne);
    }

    it('reads the marker back instead of repeating, and a second call does not reapply', async () => {
      const userId = newUserId();
      await Balance.create({ user: userId, tokenCredits: 1000 });
      const request = input(userId, -300);
      const spy = loseAcknowledgementOnce();

      const first = await methods.applyAdminBalanceAdjustment(request);

      expect(spy).toHaveBeenCalledTimes(1);
      expect(first).toMatchObject({ ok: true, receipt: { state: 'applied', balanceAfter: 700 } });
      expect(await credits(userId)).toBe(700);

      const second = await methods.applyAdminBalanceAdjustment(request);
      expect(second).toMatchObject({ ok: true, replayed: true, receipt: { state: 'applied' } });
      expect(await credits(userId)).toBe(700);
      expect(await Transaction.countDocuments({ user: userId })).toBe(1);
      expect(await markers(userId)).toHaveLength(1);
    });

    it('when the read-back fails too, answers OUTCOME_UNKNOWN and converges on retry', async () => {
      const userId = newUserId();
      await Balance.create({ user: userId, tokenCredits: 1000 });
      const request = input(userId, -300);
      loseAcknowledgementOnce();
      const realFindOne = Balance.findOne.bind(Balance);
      const readSpy = jest.spyOn(Balance, 'findOne').mockImplementation(((
        ...args: Parameters<typeof Balance.findOne>
      ) => {
        const filter = args[0] as { _id?: unknown } | undefined;
        if (filter && '_id' in filter) {
          throw new Error('read timed out');
        }
        return realFindOne(...args);
      }) as unknown as typeof Balance.findOne);

      const first = await methods.applyAdminBalanceAdjustment(request);
      expect(first).toEqual({ ok: false, code: 'OUTCOME_UNKNOWN' });
      expect((await Operation.findById(request.operationId).lean())?.state).toBe('pending');
      expect(await credits(userId)).toBe(700);

      readSpy.mockRestore();
      const second = await methods.applyAdminBalanceAdjustment(request);
      expect(second).toMatchObject({ ok: true, receipt: { state: 'applied', balanceAfter: 700 } });
      expect(await credits(userId)).toBe(700);
      expect(await Transaction.countDocuments({ user: userId })).toBe(1);
    });
  });

  describe('crash between writes', () => {
    it('pending with a marker and no ledger row is finalized by the read', async () => {
      const userId = newUserId();
      await Balance.create({ user: userId, tokenCredits: 1000 });
      const request = input(userId, 400);
      jest.spyOn(Transaction, 'create').mockRejectedValueOnce(new Error('process died'));

      const first = await methods.applyAdminBalanceAdjustment(request);
      expect(first).toEqual({ ok: false, code: 'OUTCOME_UNKNOWN' });
      expect(await credits(userId)).toBe(1400);
      expect(await Transaction.countDocuments({ user: userId })).toBe(0);

      const receipt = await methods.getAdminBalanceAdjustment(request.operationId);
      expect(receipt).toMatchObject({
        state: 'applied',
        balanceBefore: 1000,
        balanceAfter: 1400,
        ledgerRecorded: true,
      });
      expect(await credits(userId)).toBe(1400);
      expect(await Transaction.countDocuments({ user: userId })).toBe(1);
    });

    it('pending without a marker is applied by the next POST', async () => {
      const userId = newUserId();
      const balance = await Balance.create({ user: userId, tokenCredits: 1000 });
      const request = input(userId, -100);
      await Operation.create({
        _id: request.operationId,
        user: userId,
        userEmail: request.userEmail,
        balanceId: balance._id,
        deltaCredits: request.deltaCredits,
        reason: request.reason,
        actor: request.actor,
        requestHash: adminBalanceRequestHash(request),
        state: 'pending',
        transactionId: new mongoose.Types.ObjectId(),
      });

      const pending = await methods.getAdminBalanceAdjustment(request.operationId);
      expect(pending?.state).toBe('pending');

      const result = await methods.applyAdminBalanceAdjustment(request);
      expect(result).toMatchObject({
        ok: true,
        replayed: false,
        receipt: { state: 'applied', balanceAfter: 900 },
      });
      expect(await Transaction.countDocuments({ user: userId })).toBe(1);
    });
  });

  it('a debit down to exactly zero is applied', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 750 });

    const result = await methods.applyAdminBalanceAdjustment(input(userId, -750));

    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'applied', balanceBefore: 750, balanceAfter: 0 },
    });
    expect(await credits(userId)).toBe(0);
  });

  it('a debit above the available balance is rejected whole, recorded, and replays the same way', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 100 });
    const request = input(userId, -101);

    const first = await methods.applyAdminBalanceAdjustment(request);
    expect(first).toMatchObject({
      ok: true,
      replayed: false,
      receipt: {
        state: 'rejected',
        rejectCode: 'INSUFFICIENT_BALANCE',
        balanceBefore: 100,
        balanceAfter: 100,
        available: 100,
        ledgerRecorded: false,
      },
    });
    expect(await credits(userId)).toBe(100);
    expect(await Transaction.countDocuments({ user: userId })).toBe(0);

    const second = await methods.applyAdminBalanceAdjustment(request);
    expect(second).toEqual({
      ok: true,
      replayed: true,
      receipt: (first as { receipt: unknown }).receipt,
    });
    expect(await Transaction.countDocuments({ user: userId })).toBe(0);
  });

  it('reserved credits are not available for a debit', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 100 });
    await Balance.collection.updateOne({ _id: balance._id }, { $set: { reservedCredits: 50 } });

    const sixty = await methods.applyAdminBalanceAdjustment(input(userId, -60));
    expect(sixty).toMatchObject({
      ok: true,
      receipt: { state: 'rejected', rejectCode: 'INSUFFICIENT_BALANCE', available: 50 },
    });

    const fifty = await methods.applyAdminBalanceAdjustment(input(userId, -50));
    expect(fifty).toMatchObject({
      ok: true,
      receipt: { state: 'applied', balanceBefore: 100, balanceAfter: 50, available: 50 },
    });
    expect(await credits(userId)).toBe(50);
  });

  /**
   * Started together, consumption won all 200 rounds (fewer round trips), so the race never
   * reached the applying branch. Staggering its start by 0–7 ms spreads the interleavings; both
   * outcomes are asserted so the test cannot quietly go back to exercising only one.
   */
  it('a debit racing token consumption is never partial (200 rounds)', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 100 });
    const outcomes = { applied: 0, rejected: 0 };

    for (let round = 0; round < 200; round++) {
      await Balance.updateOne({ _id: balance._id }, { $set: { tokenCredits: 100 } });
      const [adjustment] = await Promise.all([
        methods.applyAdminBalanceAdjustment(input(userId, -80)),
        sleep(round % 8).then(() =>
          transactionMethods.updateBalance({ user: userId, incrementValue: -50 }),
        ),
      ]);

      expect(adjustment.ok).toBe(true);
      if (!adjustment.ok) return;
      const { receipt } = adjustment;
      const ledger = await Transaction.countDocuments({ _id: receipt.transactionId });
      if (receipt.state === 'applied') {
        outcomes.applied++;
        expect((receipt.balanceAfter ?? NaN) - (receipt.balanceBefore ?? NaN)).toBe(-80);
        expect(ledger).toBe(1);
        expect(await credits(userId)).toBe(0);
      } else {
        outcomes.rejected++;
        expect(receipt).toMatchObject({ state: 'rejected', rejectCode: 'INSUFFICIENT_BALANCE' });
        expect(receipt.balanceAfter).toBe(receipt.balanceBefore);
        expect(ledger).toBe(0);
        expect(await credits(userId)).toBe(50);
      }
    }
    expect(outcomes.applied).toBeGreaterThan(0);
    expect(outcomes.rejected).toBeGreaterThan(0);
  }, 120_000);

  it('ten simultaneous requests for one operation apply it once', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 1000 });
    const request = input(userId, 10);

    const results = await Promise.all(
      Array.from({ length: 10 }, () => methods.applyAdminBalanceAdjustment(request)),
    );

    for (const result of results) {
      expect(result).toMatchObject({ ok: true, receipt: { state: 'applied', balanceAfter: 1010 } });
    }
    expect(results.filter((r) => r.ok && !r.replayed).length).toBeGreaterThanOrEqual(1);
    expect(await credits(userId)).toBe(1010);
    expect(await Transaction.countDocuments({ user: userId })).toBe(1);
    expect(await markers(userId)).toHaveLength(1);
  });

  it('a null tokenCredits is a recorded rejection; a missing balance writes nothing', async () => {
    const userId = newUserId();
    await Balance.collection.insertOne({
      user: new mongoose.Types.ObjectId(userId),
      tokenCredits: null,
    });

    const nullCredits = await methods.applyAdminBalanceAdjustment(input(userId, 100));
    expect(nullCredits).toMatchObject({
      ok: true,
      receipt: { state: 'rejected', rejectCode: 'BALANCE_NOT_INITIALIZED' },
    });
    expect(await markers(userId)).toHaveLength(1);
    expect(await credits(userId)).toBeNull();

    const noBalance = input(newUserId(), 100);
    expect(await methods.applyAdminBalanceAdjustment(noBalance)).toEqual({
      ok: false,
      code: 'BALANCE_NOT_INITIALIZED',
    });
    expect(await Operation.countDocuments({ _id: noBalance.operationId })).toBe(0);
  });

  it('with two balance documents, the oldest one is adjusted', async () => {
    const userId = newUserId();
    const oldest = await Balance.create({ user: userId, tokenCredits: 100 });
    const newest = await Balance.create({ user: userId, tokenCredits: 900 });

    await methods.applyAdminBalanceAdjustment(input(userId, 5));

    expect((await Balance.findById(oldest._id).lean())?.tokenCredits).toBe(105);
    expect((await Balance.findById(newest._id).lean())?.tokenCredits).toBe(900);
  });

  it('keeps only the last 100 markers on the balance document', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });

    for (let i = 0; i < 120; i++) {
      await methods.applyAdminBalanceAdjustment(input(userId, 1));
    }

    expect(await markers(userId)).toHaveLength(100);
    expect(await credits(userId)).toBe(120);
    expect(await Operation.countDocuments({ user: userId, state: 'applied' })).toBe(120);
  });

  it('finalizes older pending operations that already have a marker before deciding a new one', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    const stuck = input(userId, 7);
    jest.spyOn(Transaction, 'create').mockRejectedValueOnce(new Error('process died'));
    await methods.applyAdminBalanceAdjustment(stuck);
    expect((await Operation.findById(stuck.operationId).lean())?.state).toBe('pending');

    await methods.applyAdminBalanceAdjustment(input(userId, 3));

    const settled = await Operation.findById(stuck.operationId).lean();
    expect(settled).toMatchObject({ state: 'applied', ledgerRecorded: true });
    expect(await Transaction.countDocuments({ user: userId })).toBe(2);
    expect(await credits(userId)).toBe(10);
  });

  it('refuses a new decision when an older pending operation cannot be settled', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    const stuck = input(userId, 7);
    jest.spyOn(Transaction, 'create').mockRejectedValueOnce(new Error('process died'));
    await methods.applyAdminBalanceAdjustment(stuck);

    jest.spyOn(Transaction, 'create').mockRejectedValueOnce(new Error('still down'));
    const blocked = await methods.applyAdminBalanceAdjustment(input(userId, 3));

    expect(blocked).toEqual({ ok: false, code: 'PENDING_OPERATIONS_UNRESOLVED' });
    expect(await credits(userId)).toBe(7);
  });

  it('findBalanceByUser never returns the markers', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 10 });
    await methods.applyAdminBalanceAdjustment(input(userId, 1));

    const found = await transactionMethods.findBalanceByUser(userId);

    expect(found?.tokenCredits).toBe(11);
    expect(found).not.toHaveProperty('adminOps');
    expect(await markers(userId)).toHaveLength(1);
  });

  it('runs under tenant isolation: the pipeline update is scoped, not refused', async () => {
    const userId = newUserId();
    const otherTenant = await tenantStorage.run({ tenantId: 'tenant-b' }, async () =>
      Balance.create({ user: userId, tokenCredits: 999 }),
    );
    const request = input(userId, 25);

    const result = await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
      await Balance.create({ user: userId, tokenCredits: 100 });
      return methods.applyAdminBalanceAdjustment(request);
    });

    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'applied', balanceBefore: 100, balanceAfter: 125 },
    });
    expect((await Operation.findById(request.operationId).lean())?.tenantId).toBe('tenant-a');
    expect((await Transaction.findOne({ user: userId }).lean())?.tenantId).toBe('tenant-a');
    expect((await Balance.findById(otherTenant._id).lean())?.tokenCredits).toBe(999);

    const crossTenant = await tenantStorage.run({ tenantId: 'tenant-a' }, async () =>
      Balance.updateOne({ _id: otherTenant._id }, [{ $set: { tokenCredits: 0 } }]),
    );
    expect(crossTenant.modifiedCount).toBe(0);

    const hidden = await tenantStorage.run({ tenantId: 'tenant-b' }, async () =>
      methods.getAdminBalanceAdjustment(request.operationId),
    );
    expect(hidden).toBeNull();
  });
});
