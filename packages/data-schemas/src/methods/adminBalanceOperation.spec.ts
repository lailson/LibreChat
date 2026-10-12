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
  MAX_SETTLE_ATTEMPTS,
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
    requestedBy: { id: 'service-account', email: 'dashboard-ops@capybaralabs.com.br' },
    onBehalfOf: { email: 'operador@capybaralabs.com.br', name: 'Operador' },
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
      requestedBy: { id: 'service-account', email: 'dashboard-ops@capybaralabs.com.br' },
      onBehalfOf: { email: 'operador@capybaralabs.com.br', name: 'Operador' },
      replays: [],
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
      context: 'admin-adjustment',
      rawAmount: 500,
      rate: 1,
      tokenValue: 500,
    });
  });

  it('a repeated request returns the stored receipt, moves nothing and records who repeated', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 1000 });
    const request = input(userId, 250);

    const first = await methods.applyAdminBalanceAdjustment(request);
    const second = await methods.applyAdminBalanceAdjustment({
      ...request,
      requestedBy: { id: 'other-admin', email: 'outro@capybaralabs.com.br' },
      onBehalfOf: { email: 'colega@capybaralabs.com.br' },
    });

    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.replayed).toBe(true);
    expect({ ...second.receipt, replays: [] }).toEqual(first.receipt);
    expect(second.receipt.requestedBy.id).toBe('service-account');
    expect(second.receipt.replays).toEqual([
      {
        requestedBy: { id: 'other-admin', email: 'outro@capybaralabs.com.br' },
        onBehalfOf: { email: 'colega@capybaralabs.com.br' },
        at: expect.any(String),
      },
    ]);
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
      expect(first).toMatchObject({
        ok: true,
        replayed: false,
        receipt: { state: 'applied', balanceAfter: 700 },
      });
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
      expect(second).toMatchObject({
        ok: true,
        replayed: true,
        receipt: { state: 'applied', balanceAfter: 700 },
      });
      expect(await credits(userId)).toBe(700);
      expect(await Transaction.countDocuments({ user: userId })).toBe(1);
    });
  });

  describe('crash between writes', () => {
    it('pending with a marker and no ledger row: the read writes nothing, the repeated POST finalizes', async () => {
      const userId = newUserId();
      await Balance.create({ user: userId, tokenCredits: 1000 });
      const request = input(userId, 400);
      jest.spyOn(Transaction, 'create').mockRejectedValueOnce(new Error('process died'));

      const first = await methods.applyAdminBalanceAdjustment(request);
      expect(first).toEqual({ ok: false, code: 'OUTCOME_UNKNOWN' });
      expect(await credits(userId)).toBe(1400);
      expect(await Transaction.countDocuments({ user: userId })).toBe(0);

      const before = await Operation.findById(request.operationId).lean();
      const read = await methods.getAdminBalanceAdjustment(request.operationId);
      expect(read).toMatchObject({ state: 'pending', ledgerRecorded: false });
      expect(await Operation.findById(request.operationId).lean()).toEqual(before);
      expect(await Transaction.countDocuments({ user: userId })).toBe(0);

      const retried = await methods.applyAdminBalanceAdjustment(request);
      expect(retried).toMatchObject({
        ok: true,
        replayed: true,
        receipt: {
          state: 'applied',
          balanceBefore: 1000,
          balanceAfter: 1400,
          ledgerRecorded: true,
        },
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
        requestedBy: request.requestedBy,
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
        ledgerRecorded: false,
      },
    });
    expect(await credits(userId)).toBe(100);
    expect(await Transaction.countDocuments({ user: userId })).toBe(0);

    const second = await methods.applyAdminBalanceAdjustment(request);
    expect(second.ok && first.ok).toBe(true);
    if (!second.ok || !first.ok) return;
    expect(second.replayed).toBe(true);
    expect({ ...second.receipt, replays: [] }).toEqual(first.receipt);
    expect(await Transaction.countDocuments({ user: userId })).toBe(0);
  });

  /**
   * Main (0.8.7) has no reservations. This pins that the filter reads `tokenCredits` alone; the
   * 0.8.8 merge must flip it, per the `schema/balance.ts` union rule in CUSTOMIZATION_MAP.md.
   */
  it('checks a debit against tokenCredits only (no reservations before 0.8.8)', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 100 });
    await Balance.collection.updateOne({ _id: balance._id }, { $set: { reservedCredits: 50 } });

    const result = await methods.applyAdminBalanceAdjustment(input(userId, -100));

    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'applied', balanceBefore: 100, balanceAfter: 0 },
    });
    expect(result.ok && result.receipt).not.toHaveProperty('available');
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
    expect(results.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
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

  it('refuses a user with two balance documents and writes nothing', async () => {
    const userId = newUserId();
    const oldest = await Balance.create({ user: userId, tokenCredits: 100 });
    const newest = await Balance.create({ user: userId, tokenCredits: 900 });
    const request = input(userId, 5);

    expect(await methods.applyAdminBalanceAdjustment(request)).toEqual({
      ok: false,
      code: 'MULTIPLE_BALANCES',
    });
    expect((await Balance.findById(oldest._id).lean())?.tokenCredits).toBe(100);
    expect((await Balance.findById(newest._id).lean())?.tokenCredits).toBe(900);
    expect(await Operation.countDocuments({ _id: request.operationId })).toBe(0);
  });

  it('rejects for good a pending operation whose balance document disappeared', async () => {
    const userId = newUserId();
    const gone = await Balance.create({ user: userId, tokenCredits: 100 });
    const request = input(userId, 5);
    await Operation.create({
      _id: request.operationId,
      user: userId,
      balanceId: gone._id,
      deltaCredits: request.deltaCredits,
      reason: request.reason,
      requestedBy: request.requestedBy,
      requestHash: adminBalanceRequestHash(request),
      state: 'pending',
      transactionId: new mongoose.Types.ObjectId(),
    });
    await Balance.deleteOne({ _id: gone._id });
    await Balance.create({ user: userId, tokenCredits: 100 });

    const result = await methods.applyAdminBalanceAdjustment(request);

    expect(result).toMatchObject({
      ok: true,
      replayed: false,
      receipt: { state: 'rejected', rejectCode: 'BALANCE_NOT_INITIALIZED' },
    });
    expect(await credits(userId)).toBe(100);
    const replay = await methods.applyAdminBalanceAdjustment(request);
    expect(replay).toMatchObject({ ok: true, replayed: true, receipt: { state: 'rejected' } });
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

  it('an operation whose ledger write keeps failing blocks only until it is settled for reconciliation', async () => {
    expect(MAX_SETTLE_ATTEMPTS).toBe(3);
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    const stuck = input(userId, 7);
    jest
      .spyOn(Transaction, 'create')
      .mockRejectedValueOnce(new Error('ledger down 1'))
      .mockRejectedValueOnce(new Error('ledger down 2'))
      .mockRejectedValueOnce(new Error('ledger down 3'));

    expect(await methods.applyAdminBalanceAdjustment(stuck)).toEqual({
      ok: false,
      code: 'OUTCOME_UNKNOWN',
    });

    const blocked = await methods.applyAdminBalanceAdjustment(input(userId, 3));
    expect(blocked).toEqual({
      ok: false,
      code: 'PENDING_OPERATIONS_UNRESOLVED',
      blockingOperationId: stuck.operationId,
      settleAttempts: 2,
    });
    expect(await credits(userId)).toBe(7);

    const released = await methods.applyAdminBalanceAdjustment(input(userId, 3));
    expect(released).toMatchObject({ ok: true, receipt: { state: 'applied', balanceAfter: 10 } });

    const settled = await Operation.findById(stuck.operationId).lean();
    expect(settled).toMatchObject({ state: 'applied', ledgerRecorded: false, settleAttempts: 3 });
    expect(await Transaction.countDocuments({ _id: settled?.transactionId })).toBe(0);
  });

  it('a pending operation without a marker never blocks new adjustments', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 0 });
    const orphan = input(userId, 50);
    await Operation.create({
      _id: orphan.operationId,
      user: userId,
      balanceId: balance._id,
      deltaCredits: orphan.deltaCredits,
      reason: orphan.reason,
      requestedBy: orphan.requestedBy,
      requestHash: adminBalanceRequestHash(orphan),
      state: 'pending',
      transactionId: new mongoose.Types.ObjectId(),
    });

    const next = await methods.applyAdminBalanceAdjustment(input(userId, 4));

    expect(next).toMatchObject({ ok: true, receipt: { state: 'applied', balanceAfter: 4 } });
    expect((await Operation.findById(orphan.operationId).lean())?.state).toBe('pending');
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
