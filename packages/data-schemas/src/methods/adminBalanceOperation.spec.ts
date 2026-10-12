/**
 * Runs on a standalone MongoMemoryServer on purpose: production Mongo has no replica set, so
 * nothing here may lean on multi-document transactions. Every guarantee under test comes from
 * single-document updates on the balance plus the `adminOps` marker.
 */
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type {
  AdminBalanceAdjustmentInput,
  AdminBalanceAdjustmentGate,
  IAdminBalanceOperation,
  IBalance,
} from '~/types';
import type { ITransaction } from '~/schema/transaction';
import {
  createAdminBalanceOperationMethods,
  adminBalanceRequestHash,
  MAX_SETTLE_ATTEMPTS,
  MAINTENANCE_BATCH,
} from './adminBalanceOperation';
import type { AdminBalanceOperationDeps } from './adminBalanceOperation';
import { createAuditLogMethods } from './auditLog';
import { matchModelName, findMatchingPattern } from './test-helpers';
import { createTransactionMethods } from './transaction';
import { tenantStorage } from '~/config/tenantContext';
import { createTxMethods } from './tx';
import { createModels } from '~/models';
import logger from '~/config/winston';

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
let methods: ReturnType<typeof make>;
let transactionMethods: ReturnType<typeof createTransactionMethods>;
let AuditLog: mongoose.Model<{
  action: string;
  outcome: string;
  metadata?: Record<string, unknown>;
}>;

/** Every user exists and the deployment allows adjustments, unless a test says otherwise. */
const openGate: AdminBalanceAdjustmentGate = {
  resolveUser: async (target) =>
    'userId' in target ? { id: target.userId.toLowerCase(), email: 'cliente@teste.local' } : null,
  checkFirstDecision: async () => null,
};

function make(deps: AdminBalanceOperationDeps = {}) {
  const methods = createAdminBalanceOperationMethods(mongoose, {
    recordAuditEntry: createAuditLogMethods(mongoose).recordAuditEntry,
    ...deps,
  });
  return {
    ...methods,
    applyAdminBalanceAdjustment: (
      request: AdminBalanceAdjustmentInput,
      gate: AdminBalanceAdjustmentGate = openGate,
    ) => methods.applyAdminBalanceAdjustment(request, gate),
  };
}

/** Calls `onCreate` with the transactionId of the next operation inserted. */
function captureTransactionId(onCreate: (tx: string) => void) {
  const original = Operation.create.bind(Operation);
  jest.spyOn(Operation, 'create').mockImplementationOnce((async (doc: {
    transactionId: unknown;
  }) => {
    onCreate(String(doc.transactionId));
    return original(doc);
  }) as unknown as typeof Operation.create);
}

function uid(request: AdminBalanceAdjustmentInput): string {
  return (request.target as { userId: string }).userId;
}

function hashOf(request: AdminBalanceAdjustmentInput): string {
  return adminBalanceRequestHash({ ...request, userId: uid(request) });
}

/** Ledger writes for one transactionId fail until the returned restore is called. */
function breakLedgerFor(transactionId: () => string | undefined) {
  const original = Transaction.create.bind(Transaction);
  return jest
    .spyOn(Transaction, 'create')
    .mockImplementation(((doc: { _id?: unknown }) =>
      doc?._id != null && String(doc._id) === transactionId()
        ? Promise.reject(new Error('ledger down'))
        : original(doc)) as unknown as typeof Transaction.create);
}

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
  AuditLog = mongoose.models.AuditLog;
  methods = make();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  jest.restoreAllMocks();
  await Promise.all([
    Balance.deleteMany({}),
    Operation.deleteMany({}),
    Transaction.deleteMany({}),
    AuditLog.collection.deleteMany({}),
  ]);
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
    target: { userId },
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
      { ...request, target: { userId: otherUser } },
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
    /** Only the decision write (a pipeline update) loses its acknowledgement. */
    function loseAcknowledgementOnce() {
      const original = Balance.updateOne.bind(Balance);
      let lost = false;
      return jest.spyOn(Balance, 'updateOne').mockImplementation(((
        ...args: Parameters<typeof Balance.updateOne>
      ) => {
        if (lost || !Array.isArray((args as unknown[])[1])) {
          return original(...args);
        }
        lost = true;
        return original(...args).then(() => {
          throw new Error('connection reset after write');
        });
      }) as unknown as typeof Balance.updateOne);
    }

    it('reads the marker back instead of repeating, and a second call does not reapply', async () => {
      const userId = newUserId();
      await Balance.create({ user: userId, tokenCredits: 1000 });
      const request = input(userId, -300);
      const spy = loseAcknowledgementOnce();

      const first = await methods.applyAdminBalanceAdjustment(request);

      expect(spy.mock.calls.filter((call) => Array.isArray((call as unknown[])[1]))).toHaveLength(
        1,
      );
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
        userEmail: 'cliente@teste.local',
        balanceId: balance._id,
        deltaCredits: request.deltaCredits,
        reason: request.reason,
        requestedBy: request.requestedBy,
        requestHash: hashOf(request),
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
        transactionId: null,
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
   * reached the applying branch. Staggering its start by 0–29 ms (the sweep adds round trips before the decision) spreads the interleavings; both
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
        sleep(round % 30).then(() =>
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
      receipt: { state: 'rejected', rejectCode: 'BALANCE_INVALID' },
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

  async function orphanOperation(
    request: AdminBalanceAdjustmentInput,
    balanceId: mongoose.Types.ObjectId,
  ) {
    await Operation.create({
      _id: request.operationId,
      user: uid(request),
      balanceId,
      deltaCredits: request.deltaCredits,
      reason: request.reason,
      requestedBy: request.requestedBy,
      requestHash: hashOf(request),
      state: 'pending',
      transactionId: new mongoose.Types.ObjectId(),
    });
  }

  it('a pending operation whose balance was replaced is rejected for good as BALANCE_REPLACED', async () => {
    const userId = newUserId();
    const gone = await Balance.create({ user: userId, tokenCredits: 100 });
    const request = input(userId, 5);
    await orphanOperation(request, gone._id);
    await Balance.deleteOne({ _id: gone._id });
    await Balance.create({ user: userId, tokenCredits: 100 });

    const result = await methods.applyAdminBalanceAdjustment(request);

    expect(result).toMatchObject({
      ok: true,
      replayed: false,
      receipt: { state: 'rejected', rejectCode: 'BALANCE_REPLACED', transactionId: null },
    });
    expect(await credits(userId)).toBe(100);
    const replay = await methods.applyAdminBalanceAdjustment(request);
    expect(replay).toMatchObject({ ok: true, replayed: true, receipt: { state: 'rejected' } });
  });

  it('a pending operation whose balance vanished with no replacement is BALANCE_REMOVED', async () => {
    const userId = newUserId();
    const gone = await Balance.create({ user: userId, tokenCredits: 100 });
    const request = input(userId, 5);
    await orphanOperation(request, gone._id);
    await Balance.deleteOne({ _id: gone._id });

    const result = await methods.applyAdminBalanceAdjustment(request);

    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'rejected', rejectCode: 'BALANCE_REMOVED' },
    });
  });

  it('a vanished balance does not reject an operation whose marker sits on another balance', async () => {
    const userId = newUserId();
    const gone = await Balance.create({ user: userId, tokenCredits: 100 });
    const request = input(userId, 5);
    await orphanOperation(request, gone._id);
    const op = await Operation.findById(request.operationId).lean();
    await Balance.deleteOne({ _id: gone._id });
    await Balance.collection.insertOne({
      user: new mongoose.Types.ObjectId(userId),
      tokenCredits: 105,
      adminOps: [
        {
          id: request.operationId,
          nonce: 'earlier-call',
          kind: 'applied',
          delta: 5,
          before: 100,
          after: 105,
          tx: op?.transactionId,
          at: new Date(),
        },
      ],
    });

    const result = await methods.applyAdminBalanceAdjustment(request);

    expect(result).toMatchObject({
      ok: true,
      replayed: true,
      receipt: { state: 'applied', balanceAfter: 105, ledgerRecorded: true },
    });
    expect(await credits(userId)).toBe(105);
  });

  it('with retention 0, markers of finalized operations are pulled and the array stays small', async () => {
    const pruning = make({ markerRetentionMs: 0 });
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });

    for (let i = 0; i < 30; i++) {
      await pruning.applyAdminBalanceAdjustment(input(userId, 1));
    }

    expect((await markers(userId)).length).toBeLessThanOrEqual(2);
    expect(await credits(userId)).toBe(30);
  });

  it('more than 100 concurrent adjustments never evict a pending marker; its retry does not reapply', async () => {
    const tolerant = make();
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    let stuckTx: string | undefined;
    const restore = breakLedgerFor(() => stuckTx);
    const stuck = input(userId, 7);
    const original = Operation.create.bind(Operation);
    jest.spyOn(Operation, 'create').mockImplementationOnce((async (doc: {
      transactionId: unknown;
    }) => {
      stuckTx = String(doc.transactionId);
      return original(doc);
    }) as unknown as typeof Operation.create);
    await tolerant.applyAdminBalanceAdjustment(stuck);
    expect((await Operation.findById(stuck.operationId).lean())?.state).toBe('pending');

    const results = await Promise.all(
      Array.from({ length: 120 }, () => tolerant.applyAdminBalanceAdjustment(input(userId, 1))),
    );

    expect(results.every((r) => r.ok && r.receipt.state === 'applied')).toBe(true);
    expect((await markers(userId)).map((m) => m.id)).toContain(stuck.operationId);
    expect((await Operation.findById(stuck.operationId).lean())?.settleAttempts).toBeGreaterThan(0);

    restore.mockRestore();
    const retried = await tolerant.applyAdminBalanceAdjustment(stuck);
    expect(retried).toMatchObject({ ok: true, replayed: true, receipt: { state: 'applied' } });
    expect(await credits(userId)).toBe(127);
    expect(await Transaction.countDocuments({ _id: stuckTx })).toBe(1);
  }, 60_000);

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

  it('a failing ledger never blocks new adjustments; after 3 own failures the operation closes unrecorded and a later POST records it', async () => {
    expect(MAX_SETTLE_ATTEMPTS).toBe(3);
    const strict = make();
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    let stuckTx: string | undefined;
    const restore = breakLedgerFor(() => stuckTx);
    const stuck = input(userId, 7);
    const original = Operation.create.bind(Operation);
    jest.spyOn(Operation, 'create').mockImplementationOnce((async (doc: {
      transactionId: unknown;
    }) => {
      stuckTx = String(doc.transactionId);
      return original(doc);
    }) as unknown as typeof Operation.create);

    expect(await strict.applyAdminBalanceAdjustment(stuck)).toEqual({
      ok: false,
      code: 'OUTCOME_UNKNOWN',
    });
    const second = await strict.applyAdminBalanceAdjustment(input(userId, 3));
    expect(second).toMatchObject({ ok: true, receipt: { state: 'applied', balanceAfter: 10 } });
    expect((await Operation.findById(stuck.operationId).lean())?.state).toBe('pending');

    await strict.applyAdminBalanceAdjustment(input(userId, 3));
    const closed = await Operation.findById(stuck.operationId).lean();
    expect(closed).toMatchObject({ state: 'applied', ledgerRecorded: false, settleAttempts: 3 });
    expect(await Transaction.countDocuments({ _id: stuckTx })).toBe(0);

    restore.mockRestore();
    await strict.applyAdminBalanceAdjustment(input(userId, 1));
    expect((await Operation.findById(stuck.operationId).lean())?.ledgerRecorded).toBe(true);
    expect(await Transaction.countDocuments({ _id: stuckTx })).toBe(1);
    expect(await credits(userId)).toBe(14);
  });

  it('counts one attempt per distinct failing request and closes the operation once', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    let stuckTx: string | undefined;
    breakLedgerFor(() => stuckTx);
    const stuck = input(userId, 7);
    captureTransactionId((tx) => (stuckTx = tx));
    await methods.applyAdminBalanceAdjustment(stuck);
    expect(await Operation.findById(stuck.operationId).lean()).toMatchObject({
      settleAttempts: 1,
    });

    await Promise.all(
      Array.from({ length: 5 }, () => methods.applyAdminBalanceAdjustment(input(userId, 1))),
    );

    const closed = await Operation.findById(stuck.operationId).lean();
    expect(closed).toMatchObject({ state: 'applied', ledgerRecorded: false });
    expect(new Set(closed?.settleAttemptNonces).size).toBe(closed?.settleAttempts);
    expect(closed?.settleAttempts).toBeGreaterThanOrEqual(MAX_SETTLE_ATTEMPTS);
    const audits = await AuditLog.find({
      action: 'balance.adjusted',
      'metadata.operationId': stuck.operationId,
    }).lean();
    expect(audits).toHaveLength(1);
  });

  it('a failing existence check never closes the operation as unrecorded', async () => {
    const strict = make();
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    let stuckTx: string | undefined;
    breakLedgerFor(() => stuckTx);
    const stuck = input(userId, 7);
    const original = Operation.create.bind(Operation);
    jest.spyOn(Operation, 'create').mockImplementationOnce((async (doc: {
      transactionId: unknown;
    }) => {
      stuckTx = String(doc.transactionId);
      return original(doc);
    }) as unknown as typeof Operation.create);
    const exists = jest
      .spyOn(Transaction, 'exists')
      .mockRejectedValue(new Error('read timed out') as never);

    for (let i = 0; i < 4; i++) {
      await strict.applyAdminBalanceAdjustment(stuck);
    }
    expect(await Operation.findById(stuck.operationId).lean()).toMatchObject({
      state: 'pending',
      ledgerRecorded: false,
    });

    exists.mockRestore();
    await strict.applyAdminBalanceAdjustment(stuck);
    expect(await Operation.findById(stuck.operationId).lean()).toMatchObject({
      state: 'applied',
      ledgerRecorded: false,
    });
  });

  it('a pending operation without a marker never blocks new adjustments', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 0 });
    const orphan = input(userId, 50);
    await orphanOperation(orphan, balance._id);

    const next = await methods.applyAdminBalanceAdjustment(input(userId, 4));

    expect(next).toMatchObject({ ok: true, receipt: { state: 'applied', balanceAfter: 4 } });
    expect((await Operation.findById(orphan.operationId).lean())?.state).toBe('pending');
  });

  it('reports the decided state even when the settled operation cannot be re-read', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 10 });
    const realUpdate = Operation.findOneAndUpdate.bind(Operation);
    jest
      .spyOn(Operation, 'findOneAndUpdate')
      .mockImplementation(((
        filter: unknown,
        update: { $set?: { state?: string } },
        options: unknown,
      ) =>
        update?.$set?.state
          ? { lean: async () => null }
          : realUpdate(filter as never, update as never, options as never)) as never);
    const realFindById = Operation.findById.bind(Operation);
    let reads = 0;
    jest.spyOn(Operation, 'findById').mockImplementation(((id: string) => {
      reads++;
      if (reads > 1) {
        throw new Error('read timed out');
      }
      return realFindById(id);
    }) as never);

    const result = await methods.applyAdminBalanceAdjustment(input(userId, 2));

    expect(result).toMatchObject({ ok: true, receipt: { state: 'applied', balanceAfter: 12 } });
  });

  it('audits every decision once, in the hash-chained log', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 10 });
    const credit = input(userId, 5);
    const refused = input(userId, -100);

    await methods.applyAdminBalanceAdjustment(credit);
    await methods.applyAdminBalanceAdjustment(credit);
    await methods.applyAdminBalanceAdjustment(refused);

    const entries = await AuditLog.find({ action: 'balance.adjusted' }).sort({ seq: 1 }).lean();
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      outcome: 'success',
      metadata: { operationId: credit.operationId, state: 'applied', deltaCredits: 5 },
    });
    expect(entries[1]).toMatchObject({
      outcome: 'denied',
      metadata: { operationId: refused.operationId, rejectCode: 'INSUFFICIENT_BALANCE' },
    });
  });

  describe('third review round', () => {
    const DAY = 24 * 60 * 60 * 1000;

    async function pendingWithOldMarker(userId: string, delta: number, decidedDaysAgo: number) {
      const request = input(userId, delta);
      const balance = await Balance.findOne({ user: userId }).lean();
      const transactionId = new mongoose.Types.ObjectId();
      const at = new Date(Date.now() - decidedDaysAgo * DAY);
      await Operation.create({
        _id: request.operationId,
        user: userId,
        balanceId: balance?._id,
        deltaCredits: delta,
        reason: request.reason,
        requestedBy: request.requestedBy,
        requestHash: hashOf(request),
        state: 'pending',
        transactionId,
        createdAt: at,
      });
      await Balance.collection.updateOne({ _id: balance?._id }, {
        $inc: { tokenCredits: delta },
        $push: {
          adminOps: {
            id: request.operationId,
            nonce: 'long-ago',
            kind: 'applied',
            delta,
            before: (balance?.tokenCredits ?? 0) as number,
            after: ((balance?.tokenCredits ?? 0) as number) + delta,
            tx: transactionId,
            at,
          },
        },
      } as never);
      return request;
    }

    it('1. a marker decided 2 days ago survives concurrent sweeps and its retry does not reapply', async () => {
      const userId = newUserId();
      await Balance.create({ user: userId, tokenCredits: 100 });
      const old = await pendingWithOldMarker(userId, 50, 2);

      const results = await Promise.all([
        ...Array.from({ length: 5 }, () => methods.applyAdminBalanceAdjustment(input(userId, 1))),
        methods.applyAdminBalanceAdjustment(old),
        ...Array.from({ length: 5 }, () => methods.applyAdminBalanceAdjustment(input(userId, 1))),
      ]);
      const again = await methods.applyAdminBalanceAdjustment(old);

      expect(results.every((r) => r.ok)).toBe(true);
      expect(again).toMatchObject({ ok: true, replayed: true, receipt: { state: 'applied' } });
      expect(await credits(userId)).toBe(160);
      expect((await markers(userId)).map((m) => m.id)).toContain(old.operationId);
      expect(await Transaction.countDocuments({ user: userId })).toBe(11);
    });

    it('1. pulls markers only of operations finalized more than 24h ago', async () => {
      const userId = newUserId();
      await Balance.create({ user: userId, tokenCredits: 0 });
      const expired = input(userId, 1);
      const recent = input(userId, 1);
      await methods.applyAdminBalanceAdjustment(expired);
      await methods.applyAdminBalanceAdjustment(recent);
      await Operation.updateOne(
        { _id: expired.operationId },
        { $set: { finalizedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) } },
      );

      await methods.applyAdminBalanceAdjustment(input(userId, 1));

      const ids = (await markers(userId)).map((m) => m.id);
      expect(ids).not.toContain(expired.operationId);
      expect(ids).toContain(recent.operationId);
    });

    it('2. a userId in upper case replays the same operation', async () => {
      const userId = newUserId();
      await Balance.create({ user: userId, tokenCredits: 0 });
      const request = input(userId, 3);
      await methods.applyAdminBalanceAdjustment(request);

      const upper = await methods.applyAdminBalanceAdjustment({
        ...request,
        target: { userId: userId.toUpperCase() },
      });

      expect(upper).toMatchObject({ ok: true, replayed: true, receipt: { state: 'applied' } });
      expect(await credits(userId)).toBe(3);
    });

    it('3. an e-mail replay compares the resolved user, not the e-mail snapshot', async () => {
      const userId = newUserId();
      const otherId = newUserId();
      await Balance.create({ user: userId, tokenCredits: 0 });
      const request = input(userId, 3);
      await methods.applyAdminBalanceAdjustment(request);
      const byEmail = (emails: Record<string, string>): AdminBalanceAdjustmentGate => ({
        ...openGate,
        resolveUser: async (target) =>
          'email' in target && emails[target.email] ? { id: emails[target.email] } : null,
      });
      const gate = byEmail({ 'novo@teste.local': userId, 'outro@teste.local': otherId });

      const renamed = await methods.applyAdminBalanceAdjustment(
        { ...request, target: { email: 'novo@teste.local' } },
        gate,
      );
      const other = await methods.applyAdminBalanceAdjustment(
        { ...request, target: { email: 'outro@teste.local' } },
        gate,
      );
      const deletedUser = await methods.applyAdminBalanceAdjustment(
        { ...request, target: { email: 'CLIENTE@teste.local' } },
        gate,
      );

      expect(renamed).toMatchObject({ ok: true, replayed: true });
      expect(other).toEqual({ ok: false, code: 'OPERATION_CONFLICT' });
      expect(deletedUser).toMatchObject({ ok: true, replayed: true });
    });

    it('4. a decision whose audit write failed is audited by the next request, once', async () => {
      /** The decision's own write and the same request's housekeeping retry both fail. */
      let failures = 2;
      const realAudit = createAuditLogMethods(mongoose).recordAuditEntry;
      const flaky = make({
        recordAuditEntry: async (entry, options) => {
          if (failures-- > 0) {
            throw new Error('audit store down');
          }
          return realAudit(entry, options);
        },
      });
      const userId = newUserId();
      await Balance.create({ user: userId, tokenCredits: 0 });
      const request = input(userId, 3);

      await flaky.applyAdminBalanceAdjustment(request);
      expect(await Operation.findById(request.operationId).lean()).toMatchObject({
        state: 'applied',
        auditRecorded: false,
      });
      expect(await AuditLog.countDocuments({ action: 'balance.adjusted' })).toBe(0);

      await flaky.applyAdminBalanceAdjustment(request);
      await flaky.applyAdminBalanceAdjustment(request);

      expect(await AuditLog.countDocuments({ action: 'balance.adjusted' })).toBe(1);
      expect((await Operation.findById(request.operationId).lean())?.auditRecorded).toBe(true);
    });

    it.each([
      ['credit', 10],
      ['debit', -10],
    ])('5. a NaN tokenCredits rejects a %s as BALANCE_INVALID', async (_label, delta) => {
      const userId = newUserId();
      await Balance.collection.insertOne({
        user: new mongoose.Types.ObjectId(userId),
        tokenCredits: NaN,
      });

      const result = await methods.applyAdminBalanceAdjustment(input(userId, delta));

      expect(result).toMatchObject({
        ok: true,
        receipt: { state: 'rejected', rejectCode: 'BALANCE_INVALID' },
      });
      expect(Number.isNaN(await credits(userId))).toBe(true);
    });

    it('6. a pending operation without a marker passes the new-operation gate; with one it does not', async () => {
      const userId = newUserId();
      const balance = await Balance.create({ user: userId, tokenCredits: 0 });
      const undecided = input(userId, 4);
      await orphanOperation(undecided, balance._id);
      const decided = await pendingWithOldMarker(userId, 6, 0);
      const disabled: AdminBalanceAdjustmentGate = {
        ...openGate,
        checkFirstDecision: async () => 'BALANCE_DISABLED',
      };
      const userGone: AdminBalanceAdjustmentGate = { ...openGate, resolveUser: async () => null };

      expect(await methods.applyAdminBalanceAdjustment(undecided, disabled)).toEqual({
        ok: false,
        code: 'BALANCE_DISABLED',
      });
      expect(await methods.applyAdminBalanceAdjustment(undecided, userGone)).toEqual({
        ok: false,
        code: 'USER_NOT_FOUND',
      });
      expect((await Operation.findById(undecided.operationId).lean())?.state).toBe('pending');
      expect(await credits(userId)).toBe(6);

      expect(await methods.applyAdminBalanceAdjustment(decided, disabled)).toMatchObject({
        ok: true,
        receipt: { state: 'applied', balanceAfter: 6 },
      });
    });

    it('6. a new operation behind a closed gate writes nothing', async () => {
      const userId = newUserId();
      await Balance.create({ user: userId, tokenCredits: 0 });
      const request = input(userId, 4);

      const result = await methods.applyAdminBalanceAdjustment(request, {
        ...openGate,
        checkFirstDecision: async () => 'DELTA_ABOVE_CEILING',
      });

      expect(result).toEqual({ ok: false, code: 'DELTA_ABOVE_CEILING' });
      expect(await Operation.countDocuments({ _id: request.operationId })).toBe(0);
    });

    it('8. a ledger retry logs its failure and audits its success', async () => {
      const userId = newUserId();
      await Balance.create({ user: userId, tokenCredits: 0 });
      let stuckTx: string | undefined;
      const restore = breakLedgerFor(() => stuckTx);
      const stuck = input(userId, 7);
      captureTransactionId((tx) => (stuckTx = tx));
      for (let i = 0; i < MAX_SETTLE_ATTEMPTS; i++) {
        await methods.applyAdminBalanceAdjustment(stuck);
      }
      expect(await Operation.findById(stuck.operationId).lean()).toMatchObject({
        state: 'applied',
        ledgerRecorded: false,
      });

      await methods.applyAdminBalanceAdjustment(stuck);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(`ledger retry failed for ${stuck.operationId}`),
        expect.anything(),
      );

      restore.mockRestore();
      await methods.applyAdminBalanceAdjustment(stuck);
      expect((await Operation.findById(stuck.operationId).lean())?.ledgerRecorded).toBe(true);
      const fixes = await AuditLog.find({ action: 'balance.ledger_recorded' }).lean();
      expect(fixes).toHaveLength(1);
      expect(fixes[0]).toMatchObject({ metadata: { operationId: stuck.operationId } });
    });

    it('9. housekeeping is bounded and runs after the request’s own decision', async () => {
      const userId = newUserId();
      const balance = await Balance.create({ user: userId, tokenCredits: 0 });
      const leftovers = Array.from({ length: MAINTENANCE_BATCH + 5 }, () => input(userId, 1));
      await Operation.insertMany(
        leftovers.map((request) => ({
          _id: request.operationId,
          user: userId,
          balanceId: balance._id,
          deltaCredits: 1,
          reason: request.reason,
          requestedBy: request.requestedBy,
          requestHash: hashOf(request),
          state: 'applied',
          transactionId: new mongoose.Types.ObjectId(),
          ledgerRecorded: false,
          auditRecorded: true,
          finalizedAt: new Date(),
        })),
      );
      const create = jest.spyOn(Transaction, 'create');
      const current = input(userId, 2);

      const result = await methods.applyAdminBalanceAdjustment(current);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const firstLedger = (create.mock.calls[0]?.[0] as { _id?: unknown } | undefined)?._id;
      expect(String(firstLedger)).toBe(result.receipt.transactionId);
      expect(
        await Operation.countDocuments({
          _id: { $in: leftovers.map((r) => r.operationId) },
          ledgerRecorded: true,
        }),
      ).toBe(MAINTENANCE_BATCH);
    });

    it('two requests that both read no marker still decide once (the $ne guard)', async () => {
      const userId = newUserId();
      const balance = await Balance.create({ user: userId, tokenCredits: 100 });
      const request = input(userId, 30);
      await orphanOperation(request, balance._id);
      const original = Balance.updateOne.bind(Balance);
      let arrived = 0;
      let release: () => void = () => undefined;
      const bothArrived = new Promise<void>((resolve) => (release = resolve));
      jest.spyOn(Balance, 'updateOne').mockImplementation((async (
        ...args: Parameters<typeof Balance.updateOne>
      ) => {
        if (Array.isArray((args as unknown[])[1]) && arrived < 2) {
          arrived++;
          if (arrived === 2) {
            release();
          }
          await Promise.race([bothArrived, sleep(2000)]);
        }
        return original(...args);
      }) as unknown as typeof Balance.updateOne);

      const results = await Promise.all([
        methods.applyAdminBalanceAdjustment(request),
        methods.applyAdminBalanceAdjustment(request),
      ]);

      expect(arrived).toBe(2);
      expect(results.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
      expect(await credits(userId)).toBe(130);
      expect(await Transaction.countDocuments({ user: userId })).toBe(1);
    });

    it('10. a new operation is looked up with a single read', async () => {
      const userId = newUserId();
      await Balance.create({ user: userId, tokenCredits: 0 });
      const reads = jest.spyOn(Operation, 'findById');

      await methods.applyAdminBalanceAdjustment(input(userId, 1));

      expect(reads).toHaveBeenCalledTimes(1);
    });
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
