/**
 * Deterministic tests for docs/admin-balance-operation-design.md, grouped by invariant.
 * Standalone MongoMemoryServer on purpose (production has no replica set). Races are forced
 * with barriers and failures are injected at named points; nothing relies on sleep ordering
 * except the race against `updateBalance`, which asserts both outcomes happened.
 */
import mongoose from 'mongoose';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type {
  AdminBalanceAdjustmentInput,
  AdminBalanceAdjustmentGate,
  IAdminBalanceOperation,
  IBalance,
} from '~/types';
import type { AdminBalanceOperationDeps } from './adminBalanceOperation';
import type { ITransaction } from '~/schema/transaction';
import {
  createAdminBalanceOperationMethods,
  adminBalanceRequestHash,
  decisionWrite,
  INDEX_RETRY_AFTER_MS,
  decisionFor,
  SWEEP_GRACE_MS,
  MARKER_CAP,
  PENDING_ALERT_TICKS,
  MAX_DECISION_ROUNDS,
  FINALIZE_RETRY_DELAYS_MS,
  adminBalanceSweepQueriesForTest,
  describeError,
  planManualDecision,
} from './adminBalanceOperation';
import { matchModelName, findMatchingPattern } from './test-helpers';
import { _resetStrictCache } from '~/models/plugins/tenantIsolation';
import { runAsSystem, tenantStorage } from '~/config/tenantContext';
import { createTransactionMethods } from './transaction';
import { createAuditLogMethods } from './auditLog';
import { createModels } from '~/models';
import { createTxMethods } from './tx';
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
let AuditLog: mongoose.Model<{
  action: string;
  outcome: string;
  metadata?: Record<string, unknown>;
}>;
let methods: ReturnType<typeof make>;
let transactionMethods: ReturnType<typeof createTransactionMethods>;

/** Every user exists and the deployment allows adjustments, unless a test says otherwise. */
const openGate: AdminBalanceAdjustmentGate = {
  resolveUser: async (target) =>
    'userId' in target ? { id: target.userId.toLowerCase(), email: 'cliente@teste.local' } : null,
  checkFirstDecision: async () => null,
};

function make(deps: AdminBalanceOperationDeps = {}) {
  const created = createAdminBalanceOperationMethods(mongoose, {
    recordAuditEntry: createAuditLogMethods(mongoose).recordAuditEntry,
    sleep: async () => undefined,
    ...deps,
  });
  return {
    ...created,
    applyAdminBalanceAdjustment: (
      request: AdminBalanceAdjustmentInput,
      gate: AdminBalanceAdjustmentGate = openGate,
    ) => created.applyAdminBalanceAdjustment(request, gate),
  };
}

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  const models = createModels(mongoose);
  Object.assign(mongoose.models, models);
  Balance = mongoose.models.Balance;
  Operation = mongoose.models.AdminBalanceOperation;
  Transaction = mongoose.models.Transaction;
  AuditLog = mongoose.models.AuditLog;
  await mongoose.connect(mongoServer.getUri());
  await Operation.syncIndexes();

  const txMethods = createTxMethods(mongoose, { matchModelName, findMatchingPattern });
  transactionMethods = createTransactionMethods(mongoose, {
    getMultiplier: txMethods.getMultiplier,
    getCacheMultiplier: txMethods.getCacheMultiplier,
  });
  methods = make();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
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

function uid(request: AdminBalanceAdjustmentInput): string {
  return (request.target as { userId: string }).userId;
}

async function credits(userId: string): Promise<number | null | undefined> {
  const doc = await Balance.findOne({ user: userId }).lean<IBalance>();
  return doc?.tokenCredits;
}

async function markers(userId: string) {
  const doc = await Balance.findOne({ user: userId }).select('+adminOps').lean<IBalance>();
  return doc?.adminOps ?? [];
}

async function op(id: string) {
  return Operation.findById(id).lean<IAdminBalanceOperation>();
}

async function audits(operationId?: string) {
  return AuditLog.find({
    action: 'balance.adjusted',
    ...(operationId ? { 'metadata.operationId': operationId } : {}),
  }).lean();
}

/** A pending operation as left by a crash right after insertion (T0, no decision). */
async function insertPending(
  request: AdminBalanceAdjustmentInput,
  balanceId: mongoose.Types.ObjectId,
  over: Partial<IAdminBalanceOperation> = {},
) {
  const createdAt = new Date();
  await Operation.create({
    _id: request.operationId,
    user: uid(request),
    userEmail: 'cliente@teste.local',
    balanceId,
    deltaCredits: request.deltaCredits,
    reason: request.reason,
    requestedBy: request.requestedBy,
    requestHash: adminBalanceRequestHash({ ...request, userId: uid(request) }),
    state: 'pending',
    transactionId: new mongoose.Types.ObjectId(),
    ledgerDue: false,
    auditDue: false,
    createdAt,
    pendingNextAt: createdAt,
    pendingDueSince: createdAt,
    ...over,
  });
}

/** The sweeper's clock, past the grace period of everything created so far. */
function later(ms = SWEEP_GRACE_MS + 1) {
  return new Date(Date.now() + ms);
}

/**
 * Holds the first `parties` decision writes (updates pushing a marker) until all of them arrived, then
 * releases them together, so every party has already read "no marker".
 */
/** A decision write is the update that pushes a marker (T1a/T1b). */
function isDecisionWrite(args: unknown[]): boolean {
  const update = args[1] as { $push?: { adminOps?: unknown } } | undefined;
  return Boolean(update?.$push?.adminOps);
}

function decisionBarrier(parties: number) {
  const original = Balance.updateOne.bind(Balance);
  let arrived = 0;
  let release: () => void = () => undefined;
  const all = new Promise<void>((resolve) => (release = resolve));
  jest.spyOn(Balance, 'updateOne').mockImplementation((async (
    ...args: Parameters<typeof Balance.updateOne>
  ) => {
    if (isDecisionWrite(args) && arrived < parties) {
      arrived++;
      if (arrived === parties) {
        release();
      }
      await Promise.race([all, sleep(3000)]);
    }
    return original(...args);
  }) as unknown as typeof Balance.updateOne);
  return () => arrived;
}

describe('I1 — a delta is applied at most once, by structure', () => {
  it('applies a credit once, with one ledger row and one audit entry', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 1000 });
    const request = input(userId, 500);

    const result = await methods.applyAdminBalanceAdjustment(request);

    expect(result).toMatchObject({
      ok: true,
      replayed: false,
      receipt: {
        state: 'applied',
        balanceBefore: 1000,
        balanceAfter: 1500,
        ledgerRecorded: true,
        rejectCode: null,
        voidReason: null,
      },
    });
    expect(await credits(userId)).toBe(1500);
    const rows = await Transaction.find({ user: userId }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      context: 'admin-adjustment',
      tokenType: 'credits',
      rawAmount: 500,
      rate: 1,
      tokenValue: 500,
    });
    expect(await audits(request.operationId)).toHaveLength(1);
    expect(await op(request.operationId)).toMatchObject({ ledgerDue: false, auditDue: false });
  });

  it('two requests that both read "no marker" decide once (the $ne guard)', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 100 });
    const request = input(userId, 30);
    await insertPending(request, balance._id);
    const arrived = decisionBarrier(2);

    const results = await Promise.all([
      methods.applyAdminBalanceAdjustment(request),
      methods.applyAdminBalanceAdjustment(request),
    ]);

    expect(arrived()).toBe(2);
    expect(results.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
    expect(await credits(userId)).toBe(130);
    expect(await Transaction.countDocuments({ user: userId })).toBe(1);
  });

  it('ABA: a stale request whose observed balance came back never applies twice (the $ne guard)', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 100 });
    const request = input(userId, 5);
    await insertPending(request, balance._id);
    const original = Balance.updateOne.bind(Balance);
    let arrived = 0;
    let releaseBoth: () => void = () => undefined;
    const bothRead = new Promise<void>((resolve) => (releaseBoth = resolve));
    let releaseStale: () => void = () => undefined;
    const stale = new Promise<void>((resolve) => (releaseStale = resolve));
    let firstWritten: () => void = () => undefined;
    const firstDone = new Promise<void>((resolve) => (firstWritten = resolve));
    jest.spyOn(Balance, 'updateOne').mockImplementation((async (
      ...args: Parameters<typeof Balance.updateOne>
    ) => {
      if (!isDecisionWrite(args) || arrived >= 2) {
        return original(...args);
      }
      const position = ++arrived;
      if (position === 2) {
        releaseBoth();
      }
      await bothRead;
      if (position === 1) {
        const result = await original(...args);
        firstWritten();
        return result;
      }
      await stale;
      return original(...args);
    }) as unknown as typeof Balance.updateOne);

    const both = Promise.all([
      methods.applyAdminBalanceAdjustment(request),
      methods.applyAdminBalanceAdjustment(request),
    ]);
    await firstDone;
    await Balance.collection.updateOne({ _id: balance._id }, { $set: { tokenCredits: 100 } });
    releaseStale();
    await both;

    expect(arrived).toBe(2);
    expect(await credits(userId)).toBe(100);
    expect(await markers(userId)).toHaveLength(1);
  });

  it('a POST and the sweeper behind a barrier decide once', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 100 });
    const request = input(userId, 30);
    await insertPending(request, balance._id, { pendingNextAt: new Date(0) });
    const arrived = decisionBarrier(2);

    await Promise.all([
      methods.applyAdminBalanceAdjustment(request),
      methods.sweepAdminBalanceOperations({ now: later() }),
    ]);

    expect(arrived()).toBe(2);
    expect(await credits(userId)).toBe(130);
    expect(await Transaction.countDocuments({ user: userId })).toBe(1);
  });

  it('a lost acknowledgement is resolved by re-reading the marker, never by repeating', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 1000 });
    const request = input(userId, -300);
    const original = Balance.updateOne.bind(Balance);
    let lost = false;
    jest.spyOn(Balance, 'updateOne').mockImplementation(((
      ...args: Parameters<typeof Balance.updateOne>
    ) => {
      if (lost || !isDecisionWrite(args)) {
        return original(...args);
      }
      lost = true;
      return original(...args).then(() => {
        throw new Error('connection reset after write');
      });
    }) as unknown as typeof Balance.updateOne);

    const first = await methods.applyAdminBalanceAdjustment(request);
    const second = await methods.applyAdminBalanceAdjustment(request);

    expect(first).toMatchObject({ ok: true, replayed: false, receipt: { balanceAfter: 700 } });
    expect(second).toMatchObject({ ok: true, replayed: true, receipt: { balanceAfter: 700 } });
    expect(await credits(userId)).toBe(700);
    expect(await markers(userId)).toHaveLength(1);
  });

  it('ten simultaneous requests for one operation: one decision, one non-replayed answer', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 1000 });
    const request = input(userId, 10);

    const results = await Promise.all(
      Array.from({ length: 10 }, () => methods.applyAdminBalanceAdjustment(request)),
    );

    expect(results.every((r) => r.ok && r.receipt.state === 'applied')).toBe(true);
    expect(results.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
    expect(await credits(userId)).toBe(1010);
    expect(await Transaction.countDocuments({ user: userId })).toBe(1);
  });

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
      if (receipt.state === 'applied') {
        outcomes.applied++;
        expect((receipt.balanceAfter ?? NaN) - (receipt.balanceBefore ?? NaN)).toBe(-80);
        expect(await credits(userId)).toBe(0);
      } else {
        outcomes.rejected++;
        expect(receipt.rejectCode).toBe('INSUFFICIENT_BALANCE');
        expect(await credits(userId)).toBe(50);
      }
    }
    expect(outcomes.applied).toBeGreaterThan(0);
    expect(outcomes.rejected).toBeGreaterThan(0);
  }, 120_000);

  it('markers are never removed', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    for (let i = 0; i < 30; i++) {
      await methods.applyAdminBalanceAdjustment(input(userId, 1));
    }
    await methods.sweepAdminBalanceOperations({ now: later(48 * 60 * 60 * 1000) });

    expect(await markers(userId)).toHaveLength(30);
  });
});

describe('T1 compare-and-set: every observed balance has exactly one decision', () => {
  const values: [string, unknown][] = [
    ['missing', undefined],
    ['null', null],
    ['string', '100'],
    ['NaN', NaN],
    ['+Infinity', Infinity],
    ['-Infinity', -Infinity],
    ['2^53', 2 ** 53],
    ['-2^53', -(2 ** 53)],
    ['MAX_SAFE', Number.MAX_SAFE_INTEGER],
    ['zero', 0],
    ['fraction', 49.5],
    ['fifty', 50],
    ['hundred', 100],
    ['negative', -20],
    ['decimal 500', mongoose.Types.Decimal128.fromString('500')],
    ['array [500]', [500]],
    ['long 50', mongoose.mongo.Long.fromNumber(50)],
    ['int32 50', new mongoose.mongo.Int32(50)],
  ];
  const deltas = [1, -1, -50, 50, -100, Number.MAX_SAFE_INTEGER];
  const at = new Date();
  const tx = new mongoose.Types.ObjectId();

  async function store(value: unknown, adminOps?: unknown[]) {
    const balanceId = new mongoose.Types.ObjectId();
    await Balance.collection.insertOne({
      _id: balanceId,
      user: new mongoose.Types.ObjectId(),
      ...(value === undefined ? {} : { tokenCredits: value }),
      ...(adminOps ? { adminOps } : {}),
    } as never);
    return balanceId;
  }

  it.each(deltas)('delta %p: the write built from a read matches that balance', async (delta) => {
    for (const [label, value] of values) {
      const balanceId = await store(value);
      /** What the convergence actually sees: the value as `lean()` reads it. */
      const observed = (await Balance.findById(balanceId).lean())?.tokenCredits;
      const target = { _id: 'cas-op', balanceId, deltaCredits: delta, transactionId: tx };
      const { filter, decision } = decisionWrite(target, observed, 'n', MARKER_CAP, at);
      expect([label, await Balance.countDocuments(filter)]).toEqual([label, 1]);
      expect([label, decision]).toEqual([label, decisionFor(observed, delta)]);
    }
  });

  it('decides apply, INSUFFICIENT_BALANCE or BALANCE_INVALID by domain and sign', () => {
    expect(decisionFor(100, -100).kind).toBe('applied');
    expect(decisionFor(99, -100)).toMatchObject({ kind: 'rejected', code: 'INSUFFICIENT_BALANCE' });
    expect(decisionFor(2 ** 53, 1)).toMatchObject({ code: 'BALANCE_INVALID' });
    expect(decisionFor(NaN, 1)).toMatchObject({ code: 'BALANCE_INVALID' });
    expect(decisionFor('100', 1)).toMatchObject({ code: 'BALANCE_INVALID' });
    expect(decisionFor(49.5, 1).kind).toBe('applied');
  });

  it('misses once the balance moved, the marker exists or the cap is full', async () => {
    const moved = await store(51);
    const decided = await store(10, [{ id: 'decided-op' }]);
    const full = await store(
      10,
      Array.from({ length: MARKER_CAP }, (_, i) => ({ id: `m${i}` })),
    );
    const write = (balanceId: mongoose.Types.ObjectId, observed: unknown, id = 'cas-op') =>
      decisionWrite(
        { _id: id, balanceId, deltaCredits: 1, transactionId: tx },
        observed,
        'n',
        MARKER_CAP,
        at,
      ).filter;

    expect(await Balance.countDocuments(write(moved, 50))).toBe(0);
    expect(await Balance.countDocuments(write(decided, 10, 'decided-op'))).toBe(0);
    expect(await Balance.countDocuments(write(full, 10))).toBe(0);
  });
});

/** The decision a debit or credit must reach, by the reservation's domain and the room left. */
function expectedDecision(delta: number, reservedInvalid: boolean, available: number): string {
  if (delta > 0) {
    return 'applied';
  }
  if (reservedInvalid) {
    return 'BALANCE_INVALID';
  }
  return available >= -delta ? 'applied' : 'INSUFFICIENT_BALANCE';
}

describe('reservations (0.8.x): a debit uses tokenCredits − reservedCredits', () => {
  async function balanceWith(tokenCredits: number, reservedCredits?: unknown) {
    const userId = newUserId();
    const { insertedId } = await Balance.collection.insertOne({
      user: new mongoose.Types.ObjectId(userId),
      tokenCredits,
      ...(reservedCredits === undefined ? {} : { reservedCredits }),
    } as never);
    return { userId, balanceId: insertedId as unknown as mongoose.Types.ObjectId };
  }

  it('reserved credits are not available for a debit; a credit ignores them', async () => {
    const { userId } = await balanceWith(100, 50);

    expect(await methods.applyAdminBalanceAdjustment(input(userId, -60))).toMatchObject({
      ok: true,
      receipt: { state: 'rejected', rejectCode: 'INSUFFICIENT_BALANCE', balanceBefore: 100 },
    });
    expect(await methods.applyAdminBalanceAdjustment(input(userId, -50))).toMatchObject({
      ok: true,
      receipt: { state: 'applied', balanceBefore: 100, balanceAfter: 50 },
    });
    const { userId: reservedUser } = await balanceWith(10, 1000);
    expect(await methods.applyAdminBalanceAdjustment(input(reservedUser, 5))).toMatchObject({
      ok: true,
      receipt: { state: 'applied', balanceAfter: 15 },
    });
  });

  it('a reservation taken between read and write turns the debit into a rejection, never a negative available', async () => {
    const { userId, balanceId } = await balanceWith(100);
    const original = Balance.updateOne.bind(Balance);
    let reserved = false;
    jest.spyOn(Balance, 'updateOne').mockImplementation((async (
      ...args: Parameters<typeof Balance.updateOne>
    ) => {
      if (isDecisionWrite(args) && !reserved) {
        reserved = true;
        await Balance.collection.updateOne({ _id: balanceId }, { $set: { reservedCredits: 50 } });
      }
      return original(...args);
    }) as unknown as typeof Balance.updateOne);

    const result = await methods.applyAdminBalanceAdjustment(input(userId, -60));

    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'rejected', rejectCode: 'INSUFFICIENT_BALANCE' },
    });
    expect(await credits(userId)).toBe(100);
  });

  it('a reservation released between read and write makes the debit re-read, then it applies', async () => {
    const { userId, balanceId } = await balanceWith(100, 50);
    const original = Balance.updateOne.bind(Balance);
    let writes = 0;
    jest.spyOn(Balance, 'updateOne').mockImplementation((async (
      ...args: Parameters<typeof Balance.updateOne>
    ) => {
      if (isDecisionWrite(args) && writes++ === 0) {
        await Balance.collection.updateOne({ _id: balanceId }, { $unset: { reservedCredits: '' } });
      }
      return original(...args);
    }) as unknown as typeof Balance.updateOne);

    const result = await methods.applyAdminBalanceAdjustment(input(userId, -40));

    expect(writes).toBe(2);
    expect(result).toMatchObject({ ok: true, receipt: { state: 'applied', balanceAfter: 60 } });
  });

  it.each([-40, -70, -100, 10])(
    'delta %p: the write built from a read matches that balance, for every reservation',
    async (delta) => {
      const outOfDomain: unknown[] = [
        null,
        '5',
        mongoose.Types.Decimal128.fromString('5'),
        [5],
        NaN,
        Infinity,
        -Infinity,
        -5,
      ];
      for (const reservedCredits of [undefined, 0, 30, 60, 1000, ...outOfDomain]) {
        const { balanceId } = await balanceWith(100, reservedCredits);
        const read = await Balance.findById(balanceId).select('+reservedCredits').lean();
        const target = {
          _id: 'cas-op',
          balanceId,
          deltaCredits: delta,
          transactionId: null as never,
        };
        const { filter, decision } = decisionWrite(
          target,
          read?.tokenCredits,
          'n',
          MARKER_CAP,
          new Date(),
          read?.reservedCredits,
        );
        const label = `${delta}/${String(reservedCredits)}`;
        expect([label, await Balance.countDocuments(filter)]).toEqual([label, 1]);
        const invalid = outOfDomain.includes(reservedCredits);
        const available = 100 - (typeof reservedCredits === 'number' ? reservedCredits : 0);
        const expected = expectedDecision(delta, invalid, available);
        expect([label, decision.code ?? decision.kind]).toEqual([label, expected]);
      }
    },
  );
});

describe('review of the 0.7.x merge', () => {
  async function balanceWith(fields: Record<string, unknown>) {
    const userId = newUserId();
    const { insertedId } = await Balance.collection.insertOne({
      user: new mongoose.Types.ObjectId(userId),
      ...fields,
    } as never);
    return { userId, balanceId: insertedId as unknown as mongoose.Types.ObjectId };
  }

  function countDecisionWrites() {
    const original = Balance.updateOne.bind(Balance);
    let writes = 0;
    jest.spyOn(Balance, 'updateOne').mockImplementation(((
      ...args: Parameters<typeof Balance.updateOne>
    ) => {
      if (isDecisionWrite(args)) {
        writes++;
      }
      return original(...args);
    }) as unknown as typeof Balance.updateOne);
    return () => writes;
  }

  it.each([
    ['null', null],
    ['decimal', mongoose.Types.Decimal128.fromString('10')],
    ['array', [10]],
    ['NaN', NaN],
    ['+Infinity', Infinity],
    ['-Infinity', -Infinity],
    ['negative', -5],
  ])(
    '1. reservedCredits %s is BALANCE_INVALID for a debit, with a marker, in one write',
    async (_label, reserved) => {
      const { userId } = await balanceWith({ tokenCredits: 100, reservedCredits: reserved });
      const writes = countDecisionWrites();

      const debit = await methods.applyAdminBalanceAdjustment(input(userId, -10));

      expect(debit).toMatchObject({
        ok: true,
        receipt: {
          state: 'rejected',
          rejectCode: 'BALANCE_INVALID',
          balanceBefore: 100,
          balanceAfter: 100,
          balanceReserved: null,
          balanceAvailable: null,
        },
      });
      expect(writes()).toBe(1);
      expect(await markers(userId)).toEqual([
        expect.objectContaining({
          code: 'BALANCE_INVALID',
          before: 100,
          after: 100,
          reserved: null,
        }),
      ]);
      expect(await credits(userId)).toBe(100);
      const credit = await methods.applyAdminBalanceAdjustment(input(userId, 10));
      expect(credit).toMatchObject({ ok: true, receipt: { state: 'applied', balanceAfter: 110 } });
    },
  );

  it('2. an expired reservation is pruned before a debit decision, then the debit applies', async () => {
    const { userId, balanceId } = await balanceWith({
      tokenCredits: 1000,
      reservedCredits: 500,
      reservations: [{ id: 'chat-1', amount: 500, expiresAt: new Date(Date.now() - 60_000) }],
    });

    const result = await methods.applyAdminBalanceAdjustment(input(userId, -800));

    expect(result).toMatchObject({
      ok: true,
      receipt: {
        state: 'applied',
        balanceBefore: 1000,
        balanceAfter: 200,
        balanceReserved: 0,
        balanceAvailable: 1000,
      },
    });
    const raw = await Balance.collection.findOne({ _id: balanceId });
    expect(raw).toMatchObject({ reservedCredits: 0, reservations: [] });
  });

  it('2. a live reservation is kept and counted', async () => {
    const { userId } = await balanceWith({
      tokenCredits: 1000,
      reservedCredits: 500,
      reservations: [{ id: 'chat-1', amount: 500, expiresAt: new Date(Date.now() + 60_000) }],
    });

    const result = await methods.applyAdminBalanceAdjustment(input(userId, -800));

    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'rejected', rejectCode: 'INSUFFICIENT_BALANCE', balanceReserved: 500 },
    });
  });

  it('3. receipt, marker and audit keep the reserved and available credits of the decision', async () => {
    const { userId } = await balanceWith({ tokenCredits: 100, reservedCredits: 30 });
    const request = input(userId, -50);

    const result = await methods.applyAdminBalanceAdjustment(request);

    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'applied', balanceReserved: 30, balanceAvailable: 70, balanceAfter: 50 },
    });
    expect(await markers(userId)).toEqual([
      expect.objectContaining({ reserved: 30, available: 70 }),
    ]);
    expect((await audits(request.operationId))[0]).toMatchObject({
      metadata: { balanceReserved: 30, balanceAvailable: 70 },
    });
  });

  it('4. with another index build holding the collection past the deadline, the sweeper logs and runs unhinted', async () => {
    const busy = make({ indexBuildDeadlineMs: 20, indexBuildPollMs: 5 });
    const init = jest.spyOn(Operation, 'init');
    jest
      .spyOn(Operation, 'syncIndexes')
      .mockRejectedValue(
        Object.assign(new Error('index build in progress'), { code: 276 }) as never,
      );
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 3);
    await insertPending(request, balance._id, { pendingNextAt: new Date(0) });

    const report = await busy.sweepAdminBalanceOperations({ now: later() });

    expect(init).toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('could not create the sweeper indexes'),
      expect.anything(),
    );
    expect(report.pending).toMatchObject({ processed: 1, failed: 0 });
    expect((await op(request.operationId))?.state).toBe('applied');
  });

  it('5. closeStuckAdminBalanceOperation works under TENANT_ISOLATION_STRICT, inside the tenant', async () => {
    const userId = newUserId();
    const request = input(userId, 7);
    const otherTenantBalance = await tenantStorage.run({ tenantId: 'tenant-b' }, async () =>
      Balance.create({ user: userId, tokenCredits: 999 }),
    );
    const balance = await tenantStorage.run({ tenantId: 'tenant-s' }, async () =>
      Balance.create({ user: userId, tokenCredits: 10 }),
    );
    await tenantStorage.run({ tenantId: 'tenant-s' }, async () =>
      insertPending(request, balance._id, { stuckSince: new Date() }),
    );
    process.env.TENANT_ISOLATION_STRICT = 'true';
    _resetStrictCache();
    try {
      await expect(Balance.findOne({ user: userId }).lean()).rejects.toThrow('strict mode');

      const dryRun = await methods.closeStuckAdminBalanceOperation({
        operationId: request.operationId,
        operator: 'lailson',
        apply: false,
      });
      expect(dryRun).toMatchObject({ action: 'planned', written: null, plan: { action: 'write' } });

      const applied = await methods.closeStuckAdminBalanceOperation({
        operationId: request.operationId,
        operator: 'lailson',
        apply: true,
      });
      expect(applied).toMatchObject({ action: 'planned', written: true });
      const otherAfter = await tenantStorage.run({ tenantId: 'tenant-b' }, async () =>
        Balance.findById(otherTenantBalance._id).select('+adminOps').lean(),
      );
      expect(otherAfter?.tokenCredits).toBe(999);
      expect(otherAfter?.adminOps ?? []).toEqual([]);
    } finally {
      delete process.env.TENANT_ISOLATION_STRICT;
      _resetStrictCache();
    }
    expect(await tenantStorage.run({ tenantId: 'tenant-s' }, async () => markers(userId))).toEqual([
      expect.objectContaining({
        id: request.operationId,
        nonce: 'manual:lailson',
        kind: 'applied',
      }),
    ]);
    expect(await tenantStorage.run({ tenantId: 'tenant-s' }, async () => credits(userId))).toBe(17);
  });
});

describe('last round before the merge', () => {
  async function balanceWith(fields: Record<string, unknown>) {
    const userId = newUserId();
    const { insertedId } = await Balance.collection.insertOne({
      user: new mongoose.Types.ObjectId(userId),
      ...fields,
    } as never);
    return { userId, balanceId: insertedId as unknown as mongoose.Types.ObjectId };
  }

  it('1. the manual close prunes expired reservations like the automatic convergence: 500 expired, 1000 credits, debit 800 applies', async () => {
    const { userId, balanceId } = await balanceWith({
      tokenCredits: 1000,
      reservedCredits: 500,
      reservations: [{ id: 'chat-1', amount: 500, expiresAt: new Date(Date.now() - 60_000) }],
    });
    const request = input(userId, -800);
    await insertPending(request, balanceId, { stuckSince: new Date() });
    const close = (apply: boolean) =>
      methods.closeStuckAdminBalanceOperation({
        operationId: request.operationId,
        operator: 'lailson',
        apply,
      });

    const dryRun = await close(false);
    expect(dryRun).toMatchObject({
      action: 'planned',
      written: null,
      plan: { action: 'write', decision: { kind: 'applied', reserved: 0, available: 1000 } },
    });
    expect(await Balance.collection.findOne({ _id: balanceId })).toMatchObject({
      reservedCredits: 500,
      reservations: [expect.objectContaining({ id: 'chat-1' })],
    });

    expect(await close(true)).toMatchObject({ action: 'planned', written: true });
    expect(await Balance.collection.findOne({ _id: balanceId })).toMatchObject({
      tokenCredits: 200,
      reservedCredits: 0,
      reservations: [],
    });
    await methods.sweepAdminBalanceOperations({ now: later() });
    expect(await op(request.operationId)).toMatchObject({ state: 'applied', balanceAfter: 200 });
  });

  it('2. unreadable reservations under a readable balance: the write pins that balance and misses once it moves', async () => {
    const { balanceId } = await balanceWith({ tokenCredits: 100, reservedCredits: null });
    const target = { _id: 'pin-op', balanceId, deltaCredits: -10, transactionId: null as never };

    const { filter, decision, marker } = decisionWrite(
      target,
      100,
      'n',
      MARKER_CAP,
      new Date(),
      null,
    );

    expect(decision).toMatchObject({ code: 'BALANCE_INVALID', invalid: 'reserved' });
    expect(marker).toMatchObject({ before: 100, after: 100, reserved: null });
    expect(await Balance.countDocuments(filter)).toBe(1);
    await Balance.collection.updateOne({ _id: balanceId }, { $set: { tokenCredits: 90 } });
    expect(await Balance.countDocuments(filter)).toBe(0);
  });

  it('2. reservations repaired between read and write: the BALANCE_INVALID write misses, the re-read applies', async () => {
    const { userId, balanceId } = await balanceWith({ tokenCredits: 100, reservedCredits: null });
    const original = Balance.updateOne.bind(Balance);
    let repaired = false;
    jest.spyOn(Balance, 'updateOne').mockImplementation((async (
      ...args: Parameters<typeof Balance.updateOne>
    ) => {
      if (isDecisionWrite(args) && !repaired) {
        repaired = true;
        await Balance.collection.updateOne({ _id: balanceId }, { $set: { reservedCredits: 0 } });
      }
      return original(...args);
    }) as unknown as typeof Balance.updateOne);

    const result = await methods.applyAdminBalanceAdjustment(input(userId, -10));

    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'applied', balanceBefore: 100, balanceAfter: 90, balanceReserved: 0 },
    });
  });

  it('3. the manual close returns the operation it read, with pendingLastError', async () => {
    const { balanceId, userId } = await balanceWith({ tokenCredits: 10 });
    const request = input(userId, 1);
    await insertPending(request, balanceId, {
      stuckSince: new Date(),
      pendingLastError: '13 not authorized',
      pendingFailures: 20,
    });

    const dryRun = await methods.closeStuckAdminBalanceOperation({
      operationId: request.operationId,
      operator: 'lailson',
      apply: false,
    });

    expect(dryRun).toMatchObject({
      action: 'planned',
      operation: {
        _id: request.operationId,
        pendingLastError: '13 not authorized',
        pendingFailures: 20,
      },
    });
  });

  it('5. expiry is judged by the system clock: an injected clock running ahead does not release a live reservation', async () => {
    const ahead = make({ clock: () => new Date(Date.now() + 3_600_000) });
    const { userId, balanceId } = await balanceWith({
      tokenCredits: 1000,
      reservedCredits: 500,
      reservations: [{ id: 'chat-1', amount: 500, expiresAt: new Date(Date.now() + 60_000) }],
    });

    const result = await ahead.applyAdminBalanceAdjustment(input(userId, -800));

    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'rejected', rejectCode: 'INSUFFICIENT_BALANCE', balanceReserved: 500 },
    });
    expect(await Balance.collection.findOne({ _id: balanceId })).toMatchObject({
      reservedCredits: 500,
    });
  });

  it('6. after a failed index build the sweeper does not wait again until INDEX_RETRY_AFTER_MS has passed', async () => {
    let now = Date.now();
    const busy = make({
      clock: () => new Date(now),
      indexBuildDeadlineMs: 20,
      indexBuildPollMs: 5,
    });
    const sync = jest
      .spyOn(Operation, 'syncIndexes')
      .mockRejectedValue(
        Object.assign(new Error('index build in progress'), { code: 276 }) as never,
      );
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 0 });
    const first = input(userId, 1);
    const second = input(userId, 2);
    await insertPending(first, balance._id, { pendingNextAt: new Date(0) });

    await busy.sweepAdminBalanceOperations({ now: later() });
    const attempts = sync.mock.calls.length;
    expect(attempts).toBeGreaterThan(0);

    await insertPending(second, balance._id, { pendingNextAt: new Date(0) });
    now += INDEX_RETRY_AFTER_MS - 1;
    const report = await busy.sweepAdminBalanceOperations({ now: later() });
    expect(sync.mock.calls.length).toBe(attempts);
    expect(report.pending).toMatchObject({ processed: 1, failed: 0 });
    expect((await op(second.operationId))?.state).toBe('applied');

    now += 1;
    await busy.sweepAdminBalanceOperations({ now: later() });
    expect(sync.mock.calls.length).toBeGreaterThan(attempts);
  });
});

describe('numeric domain', () => {
  it.each([
    ['null', null, 10],
    ['NaN credit', NaN, 10],
    ['NaN debit', NaN, -10],
    ['2^53 plus one', 2 ** 53, 1],
    ['-2^53 minus one', -(2 ** 53), -1],
  ])('%s is rejected as BALANCE_INVALID and left untouched', async (_label, value, delta) => {
    const userId = newUserId();
    await Balance.collection.insertOne({
      user: new mongoose.Types.ObjectId(userId),
      tokenCredits: value,
    });

    const result = await methods.applyAdminBalanceAdjustment(input(userId, delta));

    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'rejected', rejectCode: 'BALANCE_INVALID', transactionId: null },
    });
    const after = await credits(userId);
    expect(Object.is(after, value) || after === value).toBe(true);
  });
});

describe('I2 — every operation reaches a final state without the client', () => {
  it('crash after insertion: the sweeper decides it, even with balance switched off', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 10 });
    const request = input(userId, 5);
    await insertPending(request, balance._id);

    await methods.sweepAdminBalanceOperations({ now: later() });

    expect(await op(request.operationId)).toMatchObject({
      state: 'applied',
      ledgerDue: false,
      auditDue: false,
    });
    expect(await credits(userId)).toBe(15);
    const replay = await methods.applyAdminBalanceAdjustment(request, {
      ...openGate,
      checkFirstDecision: async () => 'BALANCE_DISABLED',
    });
    expect(replay).toMatchObject({ ok: true, replayed: true, receipt: { state: 'applied' } });
  });

  it('a pending operation without a marker is not gated: it converges on retry', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 10 });
    const request = input(userId, 5);
    await insertPending(request, balance._id);

    const result = await methods.applyAdminBalanceAdjustment(request, {
      resolveUser: async () => null,
      checkFirstDecision: async () => 'BALANCE_DISABLED',
    });

    expect(result).toMatchObject({ ok: true, replayed: false, receipt: { state: 'applied' } });
  });

  it('a gate refusal of a new operation writes nothing', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 10 });
    const ceiling = input(userId, 5);
    const nobody = input(userId, 5);

    expect(
      await methods.applyAdminBalanceAdjustment(ceiling, {
        ...openGate,
        checkFirstDecision: async () => 'DELTA_ABOVE_CEILING',
      }),
    ).toEqual({ ok: false, code: 'DELTA_ABOVE_CEILING' });
    expect(
      await methods.applyAdminBalanceAdjustment(nobody, {
        ...openGate,
        resolveUser: async () => null,
      }),
    ).toEqual({ ok: false, code: 'USER_NOT_FOUND' });
    expect(await Operation.countDocuments({})).toBe(0);
  });

  it("another call's marker with a lost T2 and a failed re-read: T2 is retried within the call and finalizes", async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 10 });
    const request = input(userId, 5);
    await insertPending(request, balance._id);
    await Balance.collection.updateOne({ _id: balance._id }, {
      $inc: { tokenCredits: 5 },
      $push: {
        adminOps: {
          id: request.operationId,
          nonce: 'another-call',
          kind: 'applied',
          delta: 5,
          before: 10,
          after: 15,
          at: new Date(),
        },
      },
    } as never);
    const realUpdate = Operation.findOneAndUpdate.bind(Operation);
    let dropped = false;
    jest.spyOn(Operation, 'findOneAndUpdate').mockImplementation(((
      filter: unknown,
      update: { $set?: { state?: string } },
      options: unknown,
    ) => {
      if (!dropped && update?.$set?.state) {
        dropped = true;
        return { lean: async () => null };
      }
      return realUpdate(filter as never, update as never, options as never);
    }) as never);
    const realFind = Operation.findById.bind(Operation);
    let reads = 0;
    jest.spyOn(Operation, 'findById').mockImplementation(((id: string) => {
      reads++;
      if (reads === 2) {
        throw new Error('read timed out');
      }
      return realFind(id);
    }) as never);

    const first = await methods.applyAdminBalanceAdjustment(request);

    expect(first).toMatchObject({
      ok: true,
      replayed: true,
      receipt: { state: 'applied', balanceBefore: 10, balanceAfter: 15, ledgerRecorded: true },
    });
    expect((await realFind(request.operationId).lean())?.state).toBe('applied');
    jest.restoreAllMocks();
    await methods.sweepAdminBalanceOperations({ now: later() });
    expect(await op(request.operationId)).toMatchObject({ state: 'applied', ledgerDue: false });
    expect(await credits(userId)).toBe(15);
  });

  it('fairness: 50 poisoned items back off and the 51st converges', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 0 });
    const poisoned = Array.from({ length: 50 }, () => input(userId, 1));
    for (const [index, request] of poisoned.entries()) {
      await insertPending(request, balance._id, {
        state: 'applied',
        ledgerDue: true,
        ledgerNextAt: new Date(index),
        ledgerDueSince: new Date(),
      });
    }
    const healthy = input(userId, 1);
    await insertPending(healthy, balance._id, {
      state: 'applied',
      ledgerDue: true,
      ledgerNextAt: new Date(1000),
      ledgerDueSince: new Date(),
    });
    const poisonedTx = new Set(
      (await Operation.find({ _id: { $in: poisoned.map((r) => r.operationId) } }).lean()).map((o) =>
        String(o.transactionId),
      ),
    );
    const original = Transaction.create.bind(Transaction);
    jest
      .spyOn(Transaction, 'create')
      .mockImplementation(((doc: { _id?: unknown }) =>
        poisonedTx.has(String(doc?._id))
          ? Promise.reject(new Error('poison'))
          : original(doc)) as unknown as typeof Transaction.create);
    const now = later(5 * 60_000);
    const clocked = make({ clock: () => now });

    const first = await clocked.sweepAdminBalanceOperations({ now });
    const second = await clocked.sweepAdminBalanceOperations({ now });

    expect(first.ledger).toMatchObject({ processed: 50, failed: 50 });
    expect(second.ledger).toMatchObject({ processed: 1, failed: 0 });
    expect((await op(healthy.operationId))?.ledgerDue).toBe(false);
    const backedOff = await op(poisoned[0].operationId);
    expect(backedOff?.ledgerFailures).toBe(1);
    expect(new Date(backedOff?.ledgerNextAt ?? 0).getTime()).toBeGreaterThan(now.getTime());
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('ledger queue: oldest item'));
  });

  it('backoff grows exponentially for an item that keeps failing', async () => {
    let clockNow = later();
    const clocked = make({ clock: () => clockNow });
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 1);
    await insertPending(request, balance._id, {
      state: 'applied',
      ledgerDue: true,
      ledgerNextAt: new Date(0),
      ledgerDueSince: new Date(),
    });
    jest.spyOn(Transaction, 'create').mockRejectedValue(new Error('down') as never);
    const gaps: number[] = [];
    for (let i = 0; i < 3; i++) {
      await clocked.sweepAdminBalanceOperations({ now: clockNow });
      const next = new Date((await op(request.operationId))?.ledgerNextAt ?? 0);
      gaps.push(next.getTime() - clockNow.getTime());
      clockNow = next;
    }
    expect(gaps[1]).toBe(gaps[0] * 2);
    expect(gaps[2]).toBe(gaps[1] * 2);
  });
});

describe('I3 — audit exactly once', () => {
  it('an audit write that fails is retried by the sweeper, once', async () => {
    let failures = 1;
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
    expect(await op(request.operationId)).toMatchObject({ state: 'applied', auditDue: true });
    expect(await audits(request.operationId)).toHaveLength(0);

    await flaky.sweepAdminBalanceOperations({ now: later() });
    await flaky.sweepAdminBalanceOperations({ now: later(10 * 60_000) });

    expect(await audits(request.operationId)).toHaveLength(1);
    expect((await op(request.operationId))?.auditDue).toBe(false);
  });

  it('an entry written but whose flag clear was lost is not written twice', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 3);
    const realUpdateOne = Operation.updateOne.bind(Operation);
    let lost = false;
    jest.spyOn(Operation, 'updateOne').mockImplementation(((
      filter: { auditDue?: boolean },
      update: unknown,
    ) => {
      if (!lost && filter?.auditDue === true) {
        lost = true;
        return Promise.reject(new Error('ack lost'));
      }
      return realUpdateOne(filter as never, update as never);
    }) as never);

    await methods.applyAdminBalanceAdjustment(request);
    expect((await op(request.operationId))?.auditDue).toBe(true);
    jest.restoreAllMocks();
    await methods.sweepAdminBalanceOperations({ now: later() });

    expect(await audits(request.operationId)).toHaveLength(1);
    expect((await op(request.operationId))?.auditDue).toBe(false);
  });

  it('two concurrent sweepers write exactly one entry', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 3);
    await insertPending(request, balance._id, {
      state: 'applied',
      auditDue: true,
      auditNextAt: new Date(0),
      auditDueSince: new Date(),
    });

    await Promise.all([
      methods.sweepAdminBalanceOperations({ now: later() }),
      methods.sweepAdminBalanceOperations({ now: later() }),
      methods.sweepAdminBalanceOperations({ now: later() }),
    ]);

    expect(await audits(request.operationId)).toHaveLength(1);
  });

  it('three finalizers of one operation: one winner, one ledger row, one audit entry (I7)', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 9);
    await insertPending(request, balance._id, { pendingNextAt: new Date(0) });

    await Promise.all([
      methods.applyAdminBalanceAdjustment(request),
      methods.applyAdminBalanceAdjustment(request),
      methods.sweepAdminBalanceOperations({ now: later() }),
    ]);

    expect(await credits(userId)).toBe(9);
    expect(await Transaction.countDocuments({ user: userId })).toBe(1);
    expect(await audits(request.operationId)).toHaveLength(1);
  });
});

describe('I4 — the ledger follows the balance', () => {
  it('a failed ledger write keeps the receipt final and the sweeper writes the row once', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 4);
    jest.spyOn(Transaction, 'create').mockRejectedValueOnce(new Error('ledger down') as never);

    const result = await methods.applyAdminBalanceAdjustment(request);

    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'applied', ledgerRecorded: false },
    });
    await methods.sweepAdminBalanceOperations({ now: later() });
    expect((await op(request.operationId))?.ledgerDue).toBe(false);
    expect(await Transaction.countDocuments({ user: userId })).toBe(1);
  });

  it('a row written but whose flag clear was lost is completed through E11000', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 4);
    const realUpdateOne = Operation.updateOne.bind(Operation);
    let lost = false;
    jest.spyOn(Operation, 'updateOne').mockImplementation(((
      filter: { ledgerDue?: boolean },
      update: unknown,
    ) => {
      if (!lost && filter?.ledgerDue === true) {
        lost = true;
        return Promise.reject(new Error('ack lost'));
      }
      return realUpdateOne(filter as never, update as never);
    }) as never);

    await methods.applyAdminBalanceAdjustment(request);
    expect((await op(request.operationId))?.ledgerDue).toBe(true);
    jest.restoreAllMocks();
    await methods.sweepAdminBalanceOperations({ now: later() });

    expect((await op(request.operationId))?.ledgerDue).toBe(false);
    expect(await Transaction.countDocuments({ user: userId })).toBe(1);
  });

  it('no ledger row for rejected or void operations', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    await methods.applyAdminBalanceAdjustment(input(userId, -5));
    expect(await Transaction.countDocuments({ user: userId })).toBe(0);
  });
});

describe('I5 — the receipt never says "nothing changed" when something changed', () => {
  it('balance deleted after the decision: void, not rejected, and no ledger', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 10 });
    const request = input(userId, 5);
    await insertPending(request, balance._id);
    await Balance.collection.updateOne({ _id: balance._id }, {
      $inc: { tokenCredits: 5 },
      $push: {
        adminOps: {
          id: request.operationId,
          nonce: 'earlier',
          kind: 'applied',
          delta: 5,
          before: 10,
          after: 15,
          at: new Date(),
        },
      },
    } as never);
    await Balance.deleteOne({ _id: balance._id });

    const result = await methods.applyAdminBalanceAdjustment(request);

    expect(result).toMatchObject({
      ok: true,
      receipt: {
        state: 'void',
        voidReason: 'BALANCE_DELETED',
        rejectCode: null,
        transactionId: null,
      },
    });
    expect(await Transaction.countDocuments({ user: userId })).toBe(0);
    expect(await methods.applyAdminBalanceAdjustment(request)).toMatchObject({
      ok: true,
      replayed: true,
      receipt: { state: 'void' },
    });
  });

  it('a recreated balance gets a new _id, so the old operation stays void', async () => {
    const userId = newUserId();
    const first = await Balance.create({ user: userId, tokenCredits: 10 });
    const request = input(userId, 5);
    await insertPending(request, first._id);
    await Balance.deleteOne({ _id: first._id });
    const recreated = await Balance.create({ user: userId, tokenCredits: 10 });

    const result = await methods.applyAdminBalanceAdjustment(request);

    expect(recreated._id.equals(first._id)).toBe(false);
    expect(result).toMatchObject({ ok: true, receipt: { state: 'void' } });
    expect(await credits(userId)).toBe(10);
  });

  it('a debit above the balance is rejected whole and replays the same', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 100 });
    const request = input(userId, -101);

    const first = await methods.applyAdminBalanceAdjustment(request);
    const second = await methods.applyAdminBalanceAdjustment(request);

    expect(first).toMatchObject({
      ok: true,
      replayed: false,
      receipt: { state: 'rejected', rejectCode: 'INSUFFICIENT_BALANCE', balanceAfter: 100 },
    });
    expect(second).toMatchObject({ ok: true, replayed: true, receipt: { state: 'rejected' } });
    expect(await credits(userId)).toBe(100);
  });

  it('a debit down to exactly zero is applied', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 750 });
    const result = await methods.applyAdminBalanceAdjustment(input(userId, -750));
    expect(result).toMatchObject({ ok: true, receipt: { state: 'applied', balanceAfter: 0 } });
  });
});

describe('I6 — the marker array is bounded by a code constant', () => {
  /** A balance already holding `count` markers of earlier operations. */
  async function balanceWithMarkers(userId: string, count: number) {
    const at = new Date();
    const adminOps = Array.from({ length: count }, (_, index) => ({
      id: `earlier-${index}`,
      nonce: 'earlier',
      kind: 'applied',
      delta: 1,
      before: 0,
      after: 1,
      at,
    }));
    const { insertedId } = await Balance.collection.insertOne({
      user: new mongoose.Types.ObjectId(userId),
      tokenCredits: 0,
      adminOps,
    } as never);
    return insertedId as unknown as mongoose.Types.ObjectId;
  }

  it('the cap is the code constant, whatever the environment says', async () => {
    expect(MARKER_CAP).toBe(1000);
    process.env.BALANCE_ADJUST_MARKER_CAP = '1';
    try {
      const userId = newUserId();
      await balanceWithMarkers(userId, 1);
      const result = await make().applyAdminBalanceAdjustment(input(userId, 1));
      expect(result).toMatchObject({ ok: true, receipt: { state: 'applied' } });
    } finally {
      delete process.env.BALANCE_ADJUST_MARKER_CAP;
    }
  });

  it('at the cap the next operation is a final MARKER_LIMIT and the array does not grow', async () => {
    const userId = newUserId();
    await balanceWithMarkers(userId, MARKER_CAP);

    const over = await methods.applyAdminBalanceAdjustment(input(userId, 1));

    expect(over).toMatchObject({
      ok: true,
      replayed: false,
      receipt: { state: 'rejected', rejectCode: 'MARKER_LIMIT', transactionId: null },
    });
    expect(await markers(userId)).toHaveLength(MARKER_CAP);
    expect(await credits(userId)).toBe(0);
  });

  it('two processes racing for the last slot: one applied, one MARKER_LIMIT, receipts match the balance', async () => {
    const processA = make();
    const processB = make();
    const userId = newUserId();
    const balanceId = await balanceWithMarkers(userId, MARKER_CAP - 1);
    const a = input(userId, 1);
    const b = input(userId, 2);
    await insertPending(a, balanceId);
    await insertPending(b, balanceId);
    const arrived = decisionBarrier(2);

    const results = await Promise.all([
      processA.applyAdminBalanceAdjustment(a),
      processB.applyAdminBalanceAdjustment(b),
    ]);

    expect(arrived()).toBe(2);
    const receipts = results.map((r) => (r.ok ? r.receipt : null));
    const applied = receipts.filter((r) => r?.state === 'applied');
    const limited = receipts.filter((r) => r?.rejectCode === 'MARKER_LIMIT');
    expect(applied).toHaveLength(1);
    expect(limited).toHaveLength(1);
    expect(await credits(userId)).toBe(applied[0]?.deltaCredits);
    expect(applied[0]?.balanceAfter).toBe(applied[0]?.deltaCredits);
    expect(await markers(userId)).toHaveLength(MARKER_CAP);
    expect(await Transaction.countDocuments({ user: userId })).toBe(1);
  });
});

describe('requests and replays', () => {
  it('records who repeated, and conflicts on another delta, reason or user', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 1000 });
    const request = input(userId, 250);
    await methods.applyAdminBalanceAdjustment(request);

    const replay = await methods.applyAdminBalanceAdjustment({
      ...request,
      requestedBy: { id: 'other-admin' },
    });
    expect(replay).toMatchObject({
      ok: true,
      replayed: true,
      receipt: { replays: [{ requestedBy: { id: 'other-admin' } }] },
    });
    for (const changed of [
      { ...request, deltaCredits: 251 },
      { ...request, reason: 'a different reason' },
      { ...request, target: { userId: newUserId() } },
    ]) {
      expect(await methods.applyAdminBalanceAdjustment(changed)).toEqual({
        ok: false,
        code: 'OPERATION_CONFLICT',
      });
    }
    expect(await credits(userId)).toBe(1250);
  });

  it('an upper-case userId and an e-mail resolving to the same user replay', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 3);
    await methods.applyAdminBalanceAdjustment(request);
    const byEmail: AdminBalanceAdjustmentGate = {
      ...openGate,
      resolveUser: async (target) =>
        'email' in target && target.email === 'novo@teste.local' ? { id: userId } : null,
    };

    expect(
      await methods.applyAdminBalanceAdjustment({
        ...request,
        target: { userId: userId.toUpperCase() },
      }),
    ).toMatchObject({ ok: true, replayed: true });
    expect(
      await methods.applyAdminBalanceAdjustment(
        { ...request, target: { email: 'novo@teste.local' } },
        byEmail,
      ),
    ).toMatchObject({ ok: true, replayed: true });
    expect(
      await methods.applyAdminBalanceAdjustment(
        { ...request, target: { email: 'CLIENTE@teste.local' } },
        byEmail,
      ),
    ).toMatchObject({ ok: true, replayed: true });
  });

  it('refuses a user with no balance or with two, writing nothing', async () => {
    const twice = newUserId();
    await Balance.create({ user: twice, tokenCredits: 1 });
    await Balance.create({ user: twice, tokenCredits: 2 });

    expect(await methods.applyAdminBalanceAdjustment(input(newUserId(), 1))).toEqual({
      ok: false,
      code: 'BALANCE_NOT_INITIALIZED',
    });
    expect(await methods.applyAdminBalanceAdjustment(input(twice, 1))).toEqual({
      ok: false,
      code: 'MULTIPLE_BALANCES',
    });
    expect(await Operation.countDocuments({})).toBe(0);
  });

  it('a new operation is looked up with a single read, and GET never writes', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    const reads = jest.spyOn(Operation, 'findById');
    const request = input(userId, 1);

    await methods.applyAdminBalanceAdjustment(request);
    expect(reads).toHaveBeenCalledTimes(1);

    const before = await op(request.operationId);
    await methods.getAdminBalanceAdjustment(request.operationId);
    expect(await op(request.operationId)).toEqual(before);
  });

  it('findBalanceByUser never returns the markers', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 10 });
    await methods.applyAdminBalanceAdjustment(input(userId, 1));
    const found = await transactionMethods.findBalanceByUser(userId);
    expect(found).not.toHaveProperty('adminOps');
  });
});

describe('review round 5', () => {
  it('2. a failure before anything is written is SERVICE_UNAVAILABLE and writes nothing', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 10 });
    const broken: AdminBalanceAdjustmentGate[] = [
      { ...openGate, checkFirstDecision: () => Promise.reject(new Error('config down')) },
      { ...openGate, resolveUser: () => Promise.reject(new Error('users down')) },
    ];
    for (const gate of broken) {
      expect(await methods.applyAdminBalanceAdjustment(input(userId, 1), gate)).toEqual({
        ok: false,
        code: 'SERVICE_UNAVAILABLE',
      });
    }
    jest.spyOn(Balance, 'find').mockImplementationOnce(() => {
      throw new Error('balances down');
    });
    expect(await methods.applyAdminBalanceAdjustment(input(userId, 1))).toEqual({
      ok: false,
      code: 'SERVICE_UNAVAILABLE',
    });
    expect(await Operation.countDocuments({})).toBe(0);
  });

  it('2. a failure at or after the insert is OUTCOME_UNKNOWN (the insert may have landed)', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 10 });
    const request = input(userId, 1);
    const original = Operation.create.bind(Operation);
    jest.spyOn(Operation, 'create').mockImplementationOnce((async (doc: unknown) => {
      await original(doc);
      throw new Error('ack lost on insert');
    }) as unknown as typeof Operation.create);

    expect(await methods.applyAdminBalanceAdjustment(request)).toEqual({
      ok: false,
      code: 'OUTCOME_UNKNOWN',
    });
    expect((await op(request.operationId))?.state).toBe('pending');
    jest.restoreAllMocks();
    expect(await methods.applyAdminBalanceAdjustment(request)).toMatchObject({
      ok: true,
      receipt: { state: 'applied' },
    });
  });

  it('3. each queue backs off on its own fields, reset when that queue succeeds', async () => {
    let clockNow = later();
    const clocked = make({ clock: () => clockNow });
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 1);
    await insertPending(request, balance._id, {
      state: 'applied',
      ledgerDue: true,
      ledgerNextAt: new Date(0),
      ledgerDueSince: new Date(),
      auditDue: true,
      auditNextAt: new Date(0),
      auditDueSince: new Date(),
    });
    const ledgerDown = jest
      .spyOn(Transaction, 'create')
      .mockRejectedValue(new Error('ledger down') as never);

    await clocked.sweepAdminBalanceOperations({ now: clockNow });
    expect(await op(request.operationId)).toMatchObject({
      ledgerDue: true,
      ledgerFailures: 1,
      auditDue: false,
      auditFailures: 0,
    });

    ledgerDown.mockRestore();
    clockNow = new Date(clockNow.getTime() + 60 * 60_000);
    await clocked.sweepAdminBalanceOperations({ now: clockNow });
    expect(await op(request.operationId)).toMatchObject({ ledgerDue: false, ledgerFailures: 0 });
  });

  it('4. backoff counts from the moment of the failure, not from the start of the tick', async () => {
    const tickStart = later();
    let clockNow = tickStart;
    const clocked = make({ clock: () => clockNow });
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 1);
    await insertPending(request, balance._id, {
      state: 'applied',
      ledgerDue: true,
      ledgerNextAt: new Date(0),
      ledgerDueSince: new Date(),
    });
    jest.spyOn(Transaction, 'create').mockImplementation((async () => {
      clockNow = new Date(tickStart.getTime() + 10 * 60_000);
      throw new Error('slow, then down');
    }) as unknown as typeof Transaction.create);

    await clocked.sweepAdminBalanceOperations({ now: tickStart });

    expect(new Date((await op(request.operationId))?.ledgerNextAt ?? 0).getTime()).toBe(
      tickStart.getTime() + 10 * 60_000 + SWEEP_GRACE_MS,
    );
  });

  it('5. the age alert reads when the item entered the queue, through an index, without sorting', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 1);
    const now = later();
    await insertPending(request, balance._id, {
      createdAt: new Date(now.getTime() - 2 * 24 * 60 * 60_000),
      state: 'applied',
      auditDue: true,
      auditNextAt: new Date(now.getTime() + 60_000),
      auditDueSince: new Date(now.getTime() - 3 * 60_000),
    });

    const report = await methods.sweepAdminBalanceOperations({ now });

    expect(report.audit.oldestAgeMs).toBe(3 * 60_000);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('audit queue: oldest item is 180s old'),
    );
    for (const name of ['pending', 'ledger', 'audit'] as const) {
      const { selection, oldest } = adminBalanceSweepQueriesForTest(mongoose, name, now);
      for (const query of [selection, oldest]) {
        const plan = JSON.stringify(await query.explain('queryPlanner'));
        expect([name, plan.includes('IXSCAN')]).toEqual([name, true]);
        expect([name, plan.includes('"stage":"SORT"')]).toEqual([name, false]);
      }
    }
  });

  it('6. identical retries aggregate; another caller or origin is a new entry', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 1);
    await methods.applyAdminBalanceAdjustment(request);

    for (let i = 0; i < 5; i++) {
      await methods.applyAdminBalanceAdjustment(request);
    }
    await methods.applyAdminBalanceAdjustment({ ...request, requestedBy: { id: 'other-admin' } });
    const last = await methods.applyAdminBalanceAdjustment({
      ...request,
      onBehalfOf: { email: 'colega@capybaralabs.com.br' },
    });

    expect(last.ok && last.receipt.replays.map((r) => [r.requestedBy.id, r.count])).toEqual([
      ['service-account', 5],
      ['other-admin', 1],
      ['service-account', 1],
    ]);
  });

  it('7. a void operation is audited with outcome unknown', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 10 });
    const request = input(userId, 5);
    await insertPending(request, balance._id);
    await Balance.deleteOne({ _id: balance._id });

    await methods.applyAdminBalanceAdjustment(request);

    const entries = await audits(request.operationId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ outcome: 'unknown', metadata: { state: 'void' } });
  });

  it('8. another action carrying the same key does not suppress the balance audit', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 1);
    await createAuditLogMethods(mongoose).recordAuditEntry({
      action: 'grant.assigned',
      actor: { type: 'user', id: 'someone', name: 'someone' },
      target: { type: 'role', id: 'ADMIN', name: 'ADMIN' },
      idempotencyKey: `${request.operationId}:decided`,
    });

    await methods.applyAdminBalanceAdjustment(request);

    expect(await audits(request.operationId)).toHaveLength(1);
  });
});

describe('review round 6', () => {
  afterEach(async () => {
    jest.restoreAllMocks();
    await Operation.createIndexes();
  });

  async function dueOn(
    queue: 'pending' | 'ledger' | 'audit',
    userId: string,
    balanceId: mongoose.Types.ObjectId,
  ) {
    const request = input(userId, 1);
    const fields = {
      pending: { pendingNextAt: new Date(0) },
      ledger: {
        state: 'applied',
        ledgerDue: true,
        ledgerNextAt: new Date(0),
        ledgerDueSince: new Date(),
      },
      audit: {
        state: 'applied',
        auditDue: true,
        auditNextAt: new Date(0),
        auditDueSince: new Date(),
      },
    }[queue] as Partial<IAdminBalanceOperation>;
    await insertPending(request, balanceId, fields);
    return request;
  }

  it('1. the sweeper creates its indexes before the first tick', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 0 });
    await Operation.collection.dropIndexes();
    const request = await dueOn('pending', userId, balance._id);

    await make().sweepAdminBalanceOperations({ now: later() });

    expect((await op(request.operationId))?.state).toBe('applied');
    const names = (await Operation.collection.indexes()).map((index) =>
      Object.keys(index.key).join(','),
    );
    expect(names).toEqual(
      expect.arrayContaining(['state,pendingNextAt', 'ledgerDue,ledgerDueSince']),
    );
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('retrying without hint'),
      expect.anything(),
    );
  });

  it('1. without indexes and failing to create them, the tick falls back to unhinted queries', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 0 });
    await Operation.collection.dropIndexes();
    jest.spyOn(Operation, 'syncIndexes').mockRejectedValue(new Error('no privilege') as never);
    const request = await dueOn('pending', userId, balance._id);

    const report = await make().sweepAdminBalanceOperations({ now: later() });

    expect(report.pending).toMatchObject({ processed: 1, failed: 0 });
    expect((await op(request.operationId))?.state).toBe('applied');
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('could not create the sweeper indexes'),
      expect.anything(),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('pending selection: hinted query failed, retrying without hint'),
      expect.anything(),
    );
  });

  it('2. a failing queue, or a failing age query, never stops the others', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 0 });
    const ledgerItem = await dueOn('ledger', userId, balance._id);
    const auditItem = await dueOn('audit', userId, balance._id);
    const realFind = Operation.find.bind(Operation);
    jest.spyOn(Operation, 'find').mockImplementation(((
      filter: Record<string, unknown>,
      ...rest: unknown[]
    ) => {
      if (filter?.ledgerDue === true) {
        throw new Error('ledger queue down');
      }
      return realFind(filter as never, ...(rest as []));
    }) as never);
    const realFindOne = Operation.findOne.bind(Operation);
    jest.spyOn(Operation, 'findOne').mockImplementation(((
      filter: Record<string, unknown>,
      ...rest: unknown[]
    ) => {
      if (filter && 'auditDueSince' in filter) {
        throw new Error('age query down');
      }
      return realFindOne(filter as never, ...(rest as []));
    }) as never);

    const report = await methods.sweepAdminBalanceOperations({ now: later() });

    expect(report.ledger).toMatchObject({ processed: 0, error: true });
    expect(report.audit).toMatchObject({ processed: 1, failed: 0, oldestAgeMs: null });
    expect(report.audit.error).toBeUndefined();
    expect((await op(auditItem.operationId))?.auditDue).toBe(false);
    expect((await op(ledgerItem.operationId))?.ledgerDue).toBe(true);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('audit queue age query failed'),
      expect.anything(),
    );
  });

  it('3. a schema rejection never reaches the server: INVALID_REQUEST with the field, nothing written', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 1, {
      requestedBy: { id: undefined as unknown as string, email: 'sem-id@teste.local' },
    });

    const result = await methods.applyAdminBalanceAdjustment(request);

    expect(result).toEqual({ ok: false, code: 'INVALID_REQUEST', field: 'requestedBy.id' });
    expect(await Operation.countDocuments({})).toBe(0);
  });

  it('5. two identical concurrent retries give one replay entry with count 2', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 1);
    await methods.applyAdminBalanceAdjustment(request);
    const original = Operation.findOneAndUpdate.bind(Operation);
    let arrived = 0;
    let release: () => void = () => undefined;
    const both = new Promise<void>((resolve) => (release = resolve));
    jest.spyOn(Operation, 'findOneAndUpdate').mockImplementation(((
      filter: unknown,
      update: unknown,
      options: unknown,
    ) => {
      const incremented = Object.keys((update as { $inc?: object })?.$inc ?? {});
      if (incremented.some((key) => key.startsWith('replayLog.')) && arrived < 2) {
        arrived++;
        if (arrived === 2) {
          release();
        }
        return {
          lean: async () => {
            await Promise.race([both, sleep(3000)]);
            return original(filter as never, update as never, options as never).lean();
          },
        };
      }
      return original(filter as never, update as never, options as never);
    }) as never);

    await Promise.all([
      methods.applyAdminBalanceAdjustment(request),
      methods.applyAdminBalanceAdjustment(request),
    ]);

    expect(arrived).toBe(2);
    expect(Object.values((await op(request.operationId))?.replayLog ?? {})).toEqual([
      expect.objectContaining({
        requestedBy: expect.objectContaining({ id: 'service-account' }),
        count: 2,
      }),
    ]);
  });

  it('6. the cut keeps the most recently active entries (ordered by lastAt)', async () => {
    let tick = later().getTime();
    const clocked = make({ clock: () => new Date((tick += 1000)) });
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 1);
    await clocked.applyAdminBalanceAdjustment(request);
    for (let i = 1; i <= 20; i++) {
      await clocked.applyAdminBalanceAdjustment({ ...request, requestedBy: { id: `actor-${i}` } });
    }

    await clocked.applyAdminBalanceAdjustment({ ...request, requestedBy: { id: 'actor-1' } });
    await clocked.applyAdminBalanceAdjustment({ ...request, requestedBy: { id: 'actor-21' } });

    const replays = Object.values((await op(request.operationId))?.replayLog ?? {});
    const ids = replays.map((entry) => entry.requestedBy.id);
    expect(replays).toHaveLength(20);
    expect(ids).toContain('actor-1');
    expect(ids).not.toContain('actor-2');
    expect(replays.find((entry) => entry.requestedBy.id === 'actor-1')?.count).toBe(2);
  });
});

describe('review round 7', () => {
  it('1. a decision this call wrote in the last round is finalized at once, not OUTCOME_UNKNOWN', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 1000 });
    const request = input(userId, 100);
    const original = Balance.updateOne.bind(Balance);
    let writes = 0;
    jest.spyOn(Balance, 'updateOne').mockImplementation((async (
      ...args: Parameters<typeof Balance.updateOne>
    ) => {
      if (isDecisionWrite(args) && writes++ < 2) {
        await Balance.collection.updateOne({ _id: balance._id }, { $inc: { tokenCredits: -10 } });
      }
      return original(...args);
    }) as unknown as typeof Balance.updateOne);

    const result = await methods.applyAdminBalanceAdjustment(request);

    expect(writes).toBe(3);
    expect(result).toMatchObject({
      ok: true,
      replayed: false,
      receipt: { state: 'applied', balanceBefore: 980, balanceAfter: 1080 },
    });
    expect(await credits(userId)).toBe(1080);
  });

  it.each([
    ['NumberDecimal(500)', () => mongoose.Types.Decimal128.fromString('500')],
    ['[500]', () => [500]],
  ])(
    '2. %s is BALANCE_INVALID at once, with a marker, and left untouched',
    async (_label, make500) => {
      const userId = newUserId();
      const { insertedId } = await Balance.collection.insertOne({
        user: new mongoose.Types.ObjectId(userId),
        tokenCredits: make500(),
      } as never);

      const result = await methods.applyAdminBalanceAdjustment(input(userId, 10));

      expect(result).toMatchObject({
        ok: true,
        replayed: false,
        receipt: { state: 'rejected', rejectCode: 'BALANCE_INVALID', balanceBefore: null },
      });
      expect(await markers(userId)).toHaveLength(1);
      const raw = await Balance.collection.findOne({ _id: insertedId });
      expect(JSON.stringify(raw?.tokenCredits)).toBe(JSON.stringify(make500()));
    },
  );

  it('8.1 a pending operation failing PENDING_ALERT_TICKS sweeps is only reported, and converges once contention passes', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 100 });
    const request = input(userId, 5);
    await insertPending(request, balance._id, {
      pendingNextAt: new Date(0),
      pendingFailures: PENDING_ALERT_TICKS - 1,
    });
    const original = Balance.updateOne.bind(Balance);
    const contention = jest.spyOn(Balance, 'updateOne').mockImplementation((async (
      ...args: Parameters<typeof Balance.updateOne>
    ) => {
      if (isDecisionWrite(args)) {
        await Balance.collection.updateOne({ _id: balance._id }, { $inc: { tokenCredits: -1 } });
      }
      return original(...args);
    }) as unknown as typeof Balance.updateOne);

    await methods.sweepAdminBalanceOperations({ now: later() });

    const stuck = await op(request.operationId);
    expect(stuck).toMatchObject({ state: 'pending', pendingFailures: PENDING_ALERT_TICKS });
    expect(stuck?.stuckSince).toBeInstanceOf(Date);
    expect(stuck?.pendingLastError).toContain(`no decision within ${MAX_DECISION_ROUNDS} rounds`);
    expect(await markers(userId)).toHaveLength(0);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining(
        `${request.operationId} is stuck: ${PENDING_ALERT_TICKS} failed sweeps`,
      ),
    );

    contention.mockRestore();
    await methods.sweepAdminBalanceOperations({ now: later(60 * 60_000) });

    const settled = await op(request.operationId);
    expect(settled?.state).toBe('applied');
    expect(settled).not.toHaveProperty('stuckSince');
    expect(settled).not.toHaveProperty('pendingLastError');
    expect(await credits(userId)).toBe(97 + 5);
  });

  it('8.2 a decision this call wrote is answered from its marker when T2 keeps failing; the sweeper finalizes later', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 10 });
    const request = input(userId, 5);
    const realUpdate = Operation.findOneAndUpdate.bind(Operation);
    let t2Failures = 0;
    const t2Down = jest.spyOn(Operation, 'findOneAndUpdate').mockImplementation(((
      filter: unknown,
      update: { $set?: { state?: string } },
      options: unknown,
    ) => {
      if (update?.$set?.state) {
        t2Failures++;
        throw new Error('T2 down');
      }
      return realUpdate(filter as never, update as never, options as never);
    }) as never);

    const result = await methods.applyAdminBalanceAdjustment(request);

    expect(t2Failures).toBe(3);
    expect(result).toMatchObject({
      ok: true,
      replayed: false,
      receipt: { state: 'applied', balanceBefore: 10, balanceAfter: 15, ledgerRecorded: false },
    });
    expect((await op(request.operationId))?.state).toBe('pending');
    expect(await Transaction.countDocuments({ user: userId })).toBe(0);

    t2Down.mockRestore();
    await methods.sweepAdminBalanceOperations({ now: later() });
    expect(await op(request.operationId)).toMatchObject({ state: 'applied', ledgerDue: false });
    expect(await Transaction.countDocuments({ user: userId })).toBe(1);
    expect(await credits(userId)).toBe(15);
  });

  async function opWithReplays(count: number, lastAt: Date) {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 1);
    await methods.applyAdminBalanceAdjustment(request);
    const replayLog = Object.fromEntries(
      Array.from({ length: count }, (_, i) => [
        `seed${i}`,
        { requestedBy: { id: `seed-${i}` }, onBehalfOf: null, at: lastAt, lastAt, count: 1 },
      ]),
    );
    await Operation.collection.updateOne({ _id: request.operationId } as never, {
      $set: { replayLog },
    });
    return request;
  }

  it('3. an entry whose $unset did not match stays in the returned receipt', async () => {
    const request = await opWithReplays(20, new Date(Date.now() - 60_000));
    const original = Operation.updateOne.bind(Operation);
    jest.spyOn(Operation, 'updateOne').mockImplementation((async (
      filter: Record<string, unknown>,
      update: { $unset?: Record<string, unknown> },
    ) => {
      if (update?.$unset) {
        const key = Object.keys(update.$unset)[0];
        await Operation.collection.updateOne({ _id: request.operationId } as never, {
          $set: { [`${key}.lastAt`]: new Date() },
        });
      }
      return original(filter as never, update as never);
    }) as never);

    const result = await methods.applyAdminBalanceAdjustment({
      ...request,
      requestedBy: { id: 'newcomer' },
    });

    const ids = result.ok ? result.receipt.replays.map((r) => r.requestedBy.id) : [];
    expect(ids).toContain('seed-0');
    expect(ids).toContain('newcomer');
    expect(ids).toHaveLength(21);
  });

  it('4. a failing prune never loses the replay just recorded', async () => {
    const request = await opWithReplays(20, new Date(Date.now() - 60_000));
    const original = Operation.updateOne.bind(Operation);
    jest
      .spyOn(Operation, 'updateOne')
      .mockImplementation(((filter: unknown, update: { $unset?: unknown }) =>
        update?.$unset
          ? Promise.reject(new Error('prune down'))
          : original(filter as never, update as never)) as never);

    const result = await methods.applyAdminBalanceAdjustment({
      ...request,
      requestedBy: { id: 'newcomer' },
    });

    expect(result.ok && result.receipt.replays.some((r) => r.requestedBy.id === 'newcomer')).toBe(
      true,
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('could not prune replay'),
      expect.anything(),
    );
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('could not record replay'),
      expect.anything(),
    );
  });

  it('5. the key this call just wrote is never pruned, even with the oldest lastAt', async () => {
    const request = await opWithReplays(20, new Date(Date.now() + 24 * 60 * 60_000));

    const result = await methods.applyAdminBalanceAdjustment({
      ...request,
      requestedBy: { id: 'newcomer' },
    });

    const ids = result.ok ? result.receipt.replays.map((r) => r.requestedBy.id) : [];
    expect(ids).toContain('newcomer');
    expect(ids).toHaveLength(20);
    expect(Object.keys((await op(request.operationId))?.replayLog ?? {})).toHaveLength(20);
  });
});

describe('review round 9', () => {
  /** Makes every T2 (the update that sets `state`) throw until restored. */
  function breakT2() {
    const realUpdate = Operation.findOneAndUpdate.bind(Operation);
    let failures = 0;
    const spy = jest.spyOn(Operation, 'findOneAndUpdate').mockImplementation(((
      filter: unknown,
      update: { $set?: { state?: string } },
      options: unknown,
    ) => {
      if (update?.$set?.state) {
        failures++;
        throw new Error('T2 down');
      }
      return realUpdate(filter as never, update as never, options as never);
    }) as never);
    return { spy, failures: () => failures };
  }

  it('1. a lost write acknowledgement with T2 failing answers from the marker', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 10 });
    const request = input(userId, 5);
    const original = Balance.updateOne.bind(Balance);
    let lost = false;
    jest.spyOn(Balance, 'updateOne').mockImplementation(((
      ...args: Parameters<typeof Balance.updateOne>
    ) => {
      if (lost || !isDecisionWrite(args)) {
        return original(...args);
      }
      lost = true;
      return original(...args).then(() => {
        throw new Error('connection reset after write');
      });
    }) as unknown as typeof Balance.updateOne);
    breakT2();

    const result = await methods.applyAdminBalanceAdjustment(request);

    expect(result).toMatchObject({
      ok: true,
      replayed: false,
      receipt: { state: 'applied', balanceBefore: 10, balanceAfter: 15, ledgerRecorded: false },
    });
    expect((await op(request.operationId))?.state).toBe('pending');
  });

  it('2. a client retry while T2 still fails gets the same receipt, never OUTCOME_UNKNOWN', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 10 });
    const request = input(userId, 5);
    breakT2();

    const first = await methods.applyAdminBalanceAdjustment(request);
    const retry = await methods.applyAdminBalanceAdjustment(request);

    expect(first.ok && retry.ok).toBe(true);
    if (!first.ok || !retry.ok) return;
    const decided = (receipt: typeof first.receipt) => ({
      state: receipt.state,
      balanceBefore: receipt.balanceBefore,
      balanceAfter: receipt.balanceAfter,
      decidedAt: receipt.decidedAt,
      ledgerRecorded: receipt.ledgerRecorded,
    });
    expect(decided(retry.receipt)).toEqual(decided(first.receipt));
    expect(first).toMatchObject({
      replayed: false,
      receipt: { state: 'applied', ledgerRecorded: false },
    });
    expect(retry.replayed).toBe(true);
    expect(await credits(userId)).toBe(15);
  });

  it('3. T2 attempts wait 50 then 200 ms between them', async () => {
    const waits: number[] = [];
    const recorded = make({ sleep: async (ms) => void waits.push(ms) });
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 10 });
    const t2 = breakT2();

    await recorded.applyAdminBalanceAdjustment(input(userId, 5));

    expect(FINALIZE_RETRY_DELAYS_MS).toEqual([50, 200]);
    expect(t2.failures()).toBe(3);
    expect(waits).toEqual([50, 200]);
  });

  /** A pending operation whose decision writes always miss (constant contention). */
  async function contended(failures: number) {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 100 });
    const request = input(userId, 5);
    await insertPending(request, balance._id, {
      pendingNextAt: new Date(0),
      pendingFailures: failures,
    });
    const original = Balance.updateOne.bind(Balance);
    jest.spyOn(Balance, 'updateOne').mockImplementation((async (
      ...args: Parameters<typeof Balance.updateOne>
    ) => {
      if (isDecisionWrite(args)) {
        await Balance.collection.updateOne({ _id: balance._id }, { $inc: { tokenCredits: -1 } });
      }
      return original(...args);
    }) as unknown as typeof Balance.updateOne);
    return request;
  }

  it('4. "is stuck" is logged once, on the transition, across several failing sweeps', async () => {
    const request = await contended(PENDING_ALERT_TICKS - 1);
    for (let tick = 1; tick <= 3; tick++) {
      await methods.sweepAdminBalanceOperations({ now: later(tick * 60 * 60_000) });
    }
    const stuckLogs = (logger.error as jest.Mock).mock.calls.filter((call) =>
      String(call[0]).includes(`${request.operationId} is stuck`),
    );
    expect(stuckLogs).toHaveLength(1);
    expect((await op(request.operationId))?.pendingFailures).toBe(PENDING_ALERT_TICKS + 2);
  });

  it('4. no "is stuck" log when stuckSince could not be stored', async () => {
    const request = await contended(PENDING_ALERT_TICKS - 1);
    const realUpdateOne = Operation.updateOne.bind(Operation);
    jest
      .spyOn(Operation, 'updateOne')
      .mockImplementation(((filter: Record<string, unknown>, update: unknown) =>
        'stuckSince' in (filter ?? {})
          ? Promise.reject(new Error('write refused'))
          : realUpdateOne(filter as never, update as never)) as never);

    await methods.sweepAdminBalanceOperations({ now: later() });

    expect(logger.error).not.toHaveBeenCalledWith(
      expect.stringContaining(`${request.operationId} is stuck`),
    );
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining(`could not mark ${request.operationId} as stuck`),
      expect.anything(),
    );
  });

  it('5. LastError keeps code and a truncated message, never duplicate-key values, and clears on success', async () => {
    expect(
      describeError(
        Object.assign(new Error('E11000 duplicate key error dup key: { email: "segredo@x" }'), {
          code: 11000,
        }),
      ),
    ).toBe('11000 duplicate key error');
    expect(describeError(new Error('x'.repeat(500)))).toHaveLength(200);

    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 0 });
    const request = input(userId, 1);
    await insertPending(request, balance._id, {
      state: 'applied',
      ledgerDue: true,
      ledgerNextAt: new Date(0),
      ledgerDueSince: new Date(),
    });
    const down = jest
      .spyOn(Transaction, 'create')
      .mockRejectedValue(
        Object.assign(new Error('E11000 dup key: { _id: "segredo" }'), { code: 11001 }) as never,
      );
    await methods.sweepAdminBalanceOperations({ now: later() });
    expect((await op(request.operationId))?.ledgerLastError).toBe('11001 duplicate key error');

    down.mockRestore();
    await methods.sweepAdminBalanceOperations({ now: later(60 * 60_000) });
    const done = await op(request.operationId);
    expect(done?.ledgerDue).toBe(false);
    expect(done).not.toHaveProperty('ledgerLastError');
  });

  it('6. the stuckSince index is partial on $exists, and settling unsets the field', () => {
    const stuckIndex = Operation.schema.indexes().find(([fields]) => 'stuckSince' in fields);
    expect(stuckIndex?.[1]).toMatchObject({
      partialFilterExpression: { stuckSince: { $exists: true } },
    });
  });
});

describe('review round 10', () => {
  function breakT2() {
    const realUpdate = Operation.findOneAndUpdate.bind(Operation);
    let failures = 0;
    jest.spyOn(Operation, 'findOneAndUpdate').mockImplementation(((
      filter: unknown,
      update: { $set?: { state?: string } },
      options: unknown,
    ) => {
      if (update?.$set?.state) {
        failures++;
        throw Object.assign(new Error('not primary'), { code: 10107 });
      }
      return realUpdate(filter as never, update as never, options as never);
    }) as never);
    return () => failures;
  }

  async function pendingWithMarker(nonce: string) {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 10 });
    const request = input(userId, 5);
    await insertPending(request, balance._id, { pendingNextAt: new Date(0) });
    await Balance.collection.updateOne({ _id: balance._id }, {
      $inc: { tokenCredits: 5 },
      $push: {
        adminOps: {
          id: request.operationId,
          nonce,
          kind: 'applied',
          delta: 5,
          before: 10,
          after: 15,
          at: new Date(),
        },
      },
    } as never);
    return { request, userId };
  }

  it('1. and 6. the sweeper tries T2 once per item and records the real error', async () => {
    const waits: number[] = [];
    const sweeper = make({ sleep: async (ms) => void waits.push(ms) });
    const { request } = await pendingWithMarker('earlier');
    const t2Failures = breakT2();

    await sweeper.sweepAdminBalanceOperations({ now: later() });

    expect(t2Failures()).toBe(1);
    expect(waits).toEqual([]);
    expect(await op(request.operationId)).toMatchObject({
      state: 'pending',
      pendingFailures: 1,
      pendingLastError: '10107 not primary',
    });
  });

  it("2. another call's marker, a T3 by another call and a failed re-read: OUTCOME_UNKNOWN, not the marker", async () => {
    const { request } = await pendingWithMarker('another-call');
    const realUpdate = Operation.findOneAndUpdate.bind(Operation);
    jest.spyOn(Operation, 'findOneAndUpdate').mockImplementation(((
      filter: unknown,
      update: { $set?: { state?: string } },
      options: unknown,
    ) => ({
      lean: async () => {
        if (update?.$set?.state) {
          await Operation.collection.updateOne({ _id: request.operationId } as never, {
            $set: { state: 'void', voidReason: 'BALANCE_DELETED' },
          });
        }
        return realUpdate(filter as never, update as never, options as never).lean();
      },
    })) as never);
    const realFind = Operation.findById.bind(Operation);
    let reads = 0;
    jest.spyOn(Operation, 'findById').mockImplementation(((id: string) => {
      reads++;
      if (reads > 1) {
        throw new Error('read timed out');
      }
      return realFind(id);
    }) as never);

    const result = await methods.applyAdminBalanceAdjustment(request);

    expect(result).toEqual({ ok: false, code: 'OUTCOME_UNKNOWN' });
  });

  it('2. a marker this call wrote is still answered from the marker when T2 keeps failing', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 10 });
    breakT2();
    const result = await methods.applyAdminBalanceAdjustment(input(userId, 5));
    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'applied', ledgerRecorded: false },
    });
  });

  it('3. and 4. the legacy stuckSince index is dropped and null stuckSince values are unset', async () => {
    const existing = (await Operation.collection.indexes()).map((index) => index.name);
    if (existing.includes('stuckSince_exists_1')) {
      await Operation.collection.dropIndex('stuckSince_exists_1');
    }
    await Operation.collection.createIndex(
      { stuckSince: 1 },
      { name: 'stuckSince_1', partialFilterExpression: { stuckSince: { $type: 'date' } } },
    );
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 0 });
    const legacy = input(userId, 1);
    await insertPending(legacy, balance._id, {
      state: 'applied',
      pendingNextAt: new Date(Date.now() + 60 * 60_000),
    });
    await Operation.collection.updateOne({ _id: legacy.operationId } as never, {
      $set: { stuckSince: null },
    });

    await make().sweepAdminBalanceOperations({ now: later() });

    const names = (await Operation.collection.indexes()).map((index) => index.name);
    expect(names).toContain('stuckSince_exists_1');
    expect(names).not.toContain('stuckSince_1');
    expect(
      await Operation.collection.findOne({ _id: legacy.operationId } as never),
    ).not.toHaveProperty('stuckSince');
  });

  it('5. planManualDecision builds the same guarded write as the code', async () => {
    const userId = newUserId();
    const balance = await Balance.create({ user: userId, tokenCredits: 100 });
    const request = input(userId, -30);
    await insertPending(request, balance._id, { stuckSince: new Date() });
    const stuck = (await op(request.operationId)) as IAdminBalanceOperation;
    const read = await Balance.findById(balance._id).select('+adminOps').lean();

    const plan = planManualDecision(stuck, read, 'lailson');

    expect(plan.action).toBe('write');
    if (plan.action !== 'write') return;
    expect(plan.filter).toMatchObject({
      _id: balance._id,
      'adminOps.id': { $ne: request.operationId },
      [`adminOps.${MARKER_CAP - 1}`]: { $exists: false },
    });
    expect(JSON.stringify(plan.filter)).toContain('"$type":"double"');
    expect((await Balance.updateOne(plan.filter, plan.update)).modifiedCount).toBe(1);
    expect((await Balance.updateOne(plan.filter, plan.update)).modifiedCount).toBe(0);
    await methods.sweepAdminBalanceOperations({ now: later() });
    expect(await op(request.operationId)).toMatchObject({ state: 'applied', balanceAfter: 70 });
    expect(await op(request.operationId)).not.toHaveProperty('stuckSince');
    expect(await credits(userId)).toBe(70);

    const decimal = { tokenCredits: mongoose.Types.Decimal128.fromString('500') } as never;
    const invalid = planManualDecision(stuck, decimal, 'lailson');
    expect(invalid.action === 'write' && invalid.decision).toMatchObject({
      kind: 'rejected',
      code: 'BALANCE_INVALID',
    });
    expect(invalid.action === 'write' && invalid.update.$push?.adminOps).toMatchObject({
      before: null,
      after: null,
    });
    expect(planManualDecision(stuck, null, 'x')).toEqual({ action: 'none-balance-deleted' });
    expect(
      planManualDecision(
        stuck,
        await Balance.findById(balance._id).select('+adminOps').lean(),
        'x',
      ),
    ).toMatchObject({ action: 'none-already-decided' });
  });

  it('7. duplicate-key messages lose their values whatever the code', () => {
    expect(describeError(new Error('E11000 duplicate key { email: "a@b" }'))).toBe(
      'duplicate key error',
    );
    expect(
      describeError(Object.assign(new Error('write failed: dup key: { x: 1 }'), { code: 'X' })),
    ).toBe('X duplicate key error');
  });
});

describe('pruning never leaves reservedCredits negative', () => {
  async function balanceWith(fields: Record<string, unknown>) {
    const userId = newUserId();
    const { insertedId } = await Balance.collection.insertOne({
      user: new mongoose.Types.ObjectId(userId),
      ...fields,
    } as never);
    return { userId, balanceId: insertedId as unknown as mongoose.Types.ObjectId };
  }
  const expired = () => new Date(Date.now() - 60_000);

  it('expired reservations worth more than reservedCredits: the prune stops at 0 and the debit applies', async () => {
    const { userId, balanceId } = await balanceWith({
      tokenCredits: 1000,
      reservedCredits: 100,
      reservations: [
        { id: 'chat-1', amount: 300, expiresAt: expired() },
        { id: 'chat-2', amount: 200, expiresAt: expired() },
      ],
    });

    const result = await methods.applyAdminBalanceAdjustment(input(userId, -800));

    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'applied', balanceAfter: 200, balanceReserved: 0, balanceAvailable: 1000 },
    });
    expect(await Balance.collection.findOne({ _id: balanceId })).toMatchObject({
      reservedCredits: 0,
      reservations: [],
    });
  });

  it('reservedCredits missing: the prune stops at 0 and the debit applies', async () => {
    const { userId, balanceId } = await balanceWith({
      tokenCredits: 1000,
      reservations: [{ id: 'chat-1', amount: 300, expiresAt: expired() }],
    });

    const result = await methods.applyAdminBalanceAdjustment(input(userId, -800));

    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'applied', balanceAfter: 200, balanceReserved: 0 },
    });
    expect(await Balance.collection.findOne({ _id: balanceId })).toMatchObject({
      reservedCredits: 0,
      reservations: [],
    });
  });

  it('the manual dry run plans on the clamped counter, like the prune it stands for', async () => {
    const { userId, balanceId } = await balanceWith({
      tokenCredits: 1000,
      reservedCredits: 100,
      reservations: [{ id: 'chat-1', amount: 500, expiresAt: expired() }],
    });
    const request = input(userId, -800);
    await insertPending(request, balanceId, { stuckSince: new Date() });

    const dryRun = await methods.closeStuckAdminBalanceOperation({
      operationId: request.operationId,
      operator: 'lailson',
      apply: false,
    });

    expect(dryRun).toMatchObject({
      action: 'planned',
      written: null,
      plan: { action: 'write', decision: { kind: 'applied', reserved: 0, available: 1000 } },
    });
  });
  it('an expired reservation worth more than the counter, beside a live one: the debit is BALANCE_INVALID', async () => {
    const { userId, balanceId } = await balanceWith({
      tokenCredits: 1000,
      reservedCredits: 100,
      reservations: [
        { id: 'stale', amount: 300, expiresAt: expired() },
        { id: 'live', amount: 800, expiresAt: new Date(Date.now() + 60_000) },
      ],
    });

    const result = await methods.applyAdminBalanceAdjustment(input(userId, -800));

    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'rejected', rejectCode: 'BALANCE_INVALID', balanceBefore: 1000 },
    });
    expect(await credits(userId)).toBe(1000);
    expect(await Balance.collection.findOne({ _id: balanceId })).toMatchObject({
      reservedCredits: 0,
      reservations: [expect.objectContaining({ id: 'live', amount: 800 })],
    });
  });

  it('the same state in the manual dry run plans BALANCE_INVALID too', async () => {
    const { userId, balanceId } = await balanceWith({
      tokenCredits: 1000,
      reservedCredits: 100,
      reservations: [
        { id: 'stale', amount: 300, expiresAt: expired() },
        { id: 'live', amount: 800, expiresAt: new Date(Date.now() + 60_000) },
      ],
    });
    const request = input(userId, -800);
    await insertPending(request, balanceId, { stuckSince: new Date() });

    const dryRun = await methods.closeStuckAdminBalanceOperation({
      operationId: request.operationId,
      operator: 'lailson',
      apply: false,
    });

    expect(dryRun).toMatchObject({
      action: 'planned',
      written: null,
      plan: { action: 'write', decision: { kind: 'rejected', code: 'BALANCE_INVALID' } },
    });
  });

  it('a counter below its live reservations is refused even with nothing to prune, and a credit still applies', async () => {
    const { userId } = await balanceWith({
      tokenCredits: 1000,
      reservedCredits: 0,
      reservations: [{ id: 'live', amount: 800, expiresAt: new Date(Date.now() + 60_000) }],
    });

    expect(await methods.applyAdminBalanceAdjustment(input(userId, -100))).toMatchObject({
      ok: true,
      receipt: { state: 'rejected', rejectCode: 'BALANCE_INVALID' },
    });
    expect(await methods.applyAdminBalanceAdjustment(input(userId, 10))).toMatchObject({
      ok: true,
      receipt: { state: 'applied', balanceAfter: 1010 },
    });
  });

  it('the drift rejection pins what it saw: once the live reservation is released it misses', async () => {
    const live = { id: 'live', amount: 800, expiresAt: new Date(Date.now() + 60_000) };
    const { balanceId } = await balanceWith({
      tokenCredits: 1000,
      reservedCredits: 0,
      reservations: [live],
    });
    const target = { _id: 'drift-op', balanceId, deltaCredits: -100, transactionId: null as never };
    const { filter, decision } = decisionWrite(target, 1000, 'n', MARKER_CAP, new Date(), 0, [
      live,
    ]);
    expect(decision).toMatchObject({ code: 'BALANCE_INVALID', invalid: 'drift' });

    expect(await Balance.countDocuments(filter)).toBe(1);
    await Balance.collection.updateOne({ _id: balanceId }, {
      $pull: { reservations: { id: 'live' } },
    } as never);
    expect(await Balance.countDocuments(filter)).toBe(0);
  });

  it('a failed prune leaves the expired reservation out of the drift check: the debit still applies', async () => {
    const { userId } = await balanceWith({
      tokenCredits: 1000,
      reservedCredits: 100,
      reservations: [{ id: 'stale', amount: 300, expiresAt: expired() }],
    });
    jest.spyOn(Balance, 'bulkWrite').mockRejectedValue(new Error('prune down') as never);

    expect(await methods.applyAdminBalanceAdjustment(input(userId, -500))).toMatchObject({
      ok: true,
      receipt: { state: 'applied', balanceAfter: 500, balanceReserved: 100 },
    });
  });

  it('a debit above tokenCredits is INSUFFICIENT_BALANCE whatever the counter', async () => {
    const { userId } = await balanceWith({
      tokenCredits: 50,
      reservedCredits: 0,
      reservations: [{ id: 'live', amount: 800, expiresAt: new Date(Date.now() + 60_000) }],
    });

    expect(await methods.applyAdminBalanceAdjustment(input(userId, -100))).toMatchObject({
      ok: true,
      receipt: { state: 'rejected', rejectCode: 'INSUFFICIENT_BALANCE' },
    });
  });

  it('a reservation amount that cannot be summed leaves the counter untrusted', async () => {
    const live = new Date(Date.now() + 60_000);
    const { userId } = await balanceWith({
      tokenCredits: 1000,
      reservedCredits: 0,
      reservations: [
        { id: 'a', amount: 800, expiresAt: live },
        { id: 'b', amount: -800, expiresAt: live },
      ],
    });

    expect(await methods.applyAdminBalanceAdjustment(input(userId, -800))).toMatchObject({
      ok: true,
      receipt: { state: 'rejected', rejectCode: 'BALANCE_INVALID' },
    });
  });

  it('a chat prune and admission between the read and the apply write: the debit never lands on held credits', async () => {
    const { userId, balanceId } = await balanceWith({
      tokenCredits: 1000,
      reservedCredits: 800,
      reservations: [
        { id: 'live', amount: 800, expiresAt: new Date(Date.now() + 60_000) },
        { id: 'stale', amount: 1000, expiresAt: expired() },
      ],
    });
    /** The admin's own prune fails, so its read keeps `stale` and decides on rc 800, live 800. */
    const realBulkWrite = Balance.bulkWrite.bind(Balance);
    let bulkWrites = 0;
    jest
      .spyOn(Balance, 'bulkWrite')
      .mockImplementation(((...args: Parameters<typeof Balance.bulkWrite>) =>
        bulkWrites++ === 0
          ? Promise.reject(new Error('prune down'))
          : realBulkWrite(...args)) as unknown as typeof Balance.bulkWrite);
    /** Before the first decision write, the chat prunes `stale` (clamp to 0) and admits 100. */
    const realUpdateOne = Balance.updateOne.bind(Balance);
    let decisionWrites = 0;
    jest.spyOn(Balance, 'updateOne').mockImplementation((async (
      ...args: Parameters<typeof Balance.updateOne>
    ) => {
      if (isDecisionWrite(args) && decisionWrites++ === 0) {
        await transactionMethods.reserveBalance({
          user: userId,
          reservationId: 'chat-new',
          amount: 100,
          expiresAt: new Date(Date.now() + 60_000),
        });
      }
      return realUpdateOne(...args);
    }) as unknown as typeof Balance.updateOne);

    const result = await methods.applyAdminBalanceAdjustment(input(userId, -200));

    const raw = await Balance.collection.findOne({ _id: balanceId });
    expect(raw).toMatchObject({ tokenCredits: 1000, reservedCredits: 100 });
    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'rejected', rejectCode: 'BALANCE_INVALID' },
    });
    expect(decisionWrites).toBe(2);
    expect((raw?.reservations as { id: string }[]).map((r) => r.id)).toEqual(['live', 'chat-new']);
  });

  it('a reservation pushed without moving the counter still makes the apply miss ($size)', async () => {
    const { userId, balanceId } = await balanceWith({
      tokenCredits: 1000,
      reservedCredits: 800,
      reservations: [{ id: 'live', amount: 800, expiresAt: new Date(Date.now() + 60_000) }],
    });
    const realUpdateOne = Balance.updateOne.bind(Balance);
    let decisionWrites = 0;
    jest.spyOn(Balance, 'updateOne').mockImplementation((async (
      ...args: Parameters<typeof Balance.updateOne>
    ) => {
      if (isDecisionWrite(args) && decisionWrites++ === 0) {
        await Balance.collection.updateOne({ _id: balanceId }, {
          $push: {
            reservations: { id: 'other', amount: 100, expiresAt: new Date(Date.now() + 60_000) },
          },
        } as never);
      }
      return realUpdateOne(...args);
    }) as unknown as typeof Balance.updateOne);

    const result = await methods.applyAdminBalanceAdjustment(input(userId, -200));

    expect(await credits(userId)).toBe(1000);
    expect(result).toMatchObject({
      ok: true,
      receipt: { state: 'rejected', rejectCode: 'BALANCE_INVALID' },
    });
    expect(decisionWrites).toBe(2);
  });

  it('renewing a live reservation between the read and the write does not cost a round', async () => {
    const { userId, balanceId } = await balanceWith({
      tokenCredits: 1000,
      reservedCredits: 300,
      reservations: [{ id: 'live', amount: 300, expiresAt: new Date(Date.now() + 60_000) }],
    });
    const realUpdateOne = Balance.updateOne.bind(Balance);
    let decisionWrites = 0;
    jest.spyOn(Balance, 'updateOne').mockImplementation((async (
      ...args: Parameters<typeof Balance.updateOne>
    ) => {
      if (isDecisionWrite(args) && decisionWrites++ === 0) {
        await Balance.collection.updateOne(
          { _id: balanceId },
          { $set: { 'reservations.0.expiresAt': new Date(Date.now() + 120_000) } },
        );
      }
      return realUpdateOne(...args);
    }) as unknown as typeof Balance.updateOne);

    const result = await methods.applyAdminBalanceAdjustment(input(userId, -200));

    expect(result).toMatchObject({ ok: true, receipt: { state: 'applied', balanceAfter: 800 } });
    expect(decisionWrites).toBe(1);
  });

  it('a Decimal128 counter is out of the domain in the dry run and in the apply alike', async () => {
    const { userId, balanceId } = await balanceWith({
      tokenCredits: 1000,
      reservedCredits: mongoose.mongo.Decimal128.fromString('100'),
      reservations: [{ id: 'chat-1', amount: 300, expiresAt: expired() }],
    });
    const request = input(userId, -800);
    await insertPending(request, balanceId, { stuckSince: new Date() });
    const close = (apply: boolean) =>
      methods.closeStuckAdminBalanceOperation({
        operationId: request.operationId,
        operator: 'lailson',
        apply,
      });
    const rejected = {
      action: 'planned',
      plan: { action: 'write', decision: { kind: 'rejected', code: 'BALANCE_INVALID' } },
    };

    expect(await close(false)).toMatchObject(rejected);
    expect(await close(true)).toMatchObject({ ...rejected, written: true });
  });
});

describe('DocumentDB-conservative query shapes (fork policy)', () => {
  /**
   * The repo-wide guard (`documentdb.spec.ts`) bans pipeline updates; that rule covers this file
   * too. The forms below are a stricter, fork-only policy for this file: the 12/10 review asked
   * to avoid a `$type` list and `$not` around `$type`. Upstream itself uses `$not: { $type }` in
   * a path verified against DocumentDB (message.ts, #15375), so the ban is NOT added to the
   * upstream guard; this file just uses the single-type `$or` and `$nor` forms.
   */
  it('uses no $type list and no $not around $type', () => {
    const source = readFileSync(join(__dirname, 'adminBalanceOperation.ts'), 'utf8');
    expect(source.match(/\$type['"]?\s*:\s*\[/g)).toBeNull();
    expect(source.match(/\$not['"]?\s*:\s*\{\s*['"]?\$type/g)).toBeNull();
  });
});

describe('tenant isolation', () => {
  it('scopes the decision write and runs each swept operation in its own tenant', async () => {
    const userId = newUserId();
    const otherTenant = await tenantStorage.run({ tenantId: 'tenant-b' }, async () =>
      Balance.create({ user: userId, tokenCredits: 999 }),
    );
    const request = input(userId, 25);
    const result = await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
      await Balance.create({ user: userId, tokenCredits: 100 });
      return methods.applyAdminBalanceAdjustment(request);
    });
    expect(result).toMatchObject({ ok: true, receipt: { balanceAfter: 125 } });
    expect((await Balance.findById(otherTenant._id).lean())?.tokenCredits).toBe(999);
    expect((await op(request.operationId))?.tenantId).toBe('tenant-a');

    const stranded = input(userId, 7);
    const tenantA = await Balance.findOne({ user: userId, tenantId: 'tenant-a' }).lean();
    await tenantStorage.run({ tenantId: 'tenant-a' }, async () =>
      insertPending(stranded, tenantA?._id as mongoose.Types.ObjectId, {
        pendingNextAt: new Date(0),
      }),
    );
    await methods.sweepAdminBalanceOperations({ now: later() });

    expect((await op(stranded.operationId))?.state).toBe('applied');
    expect((await Balance.findById(tenantA?._id).lean())?.tokenCredits).toBe(132);
    expect((await Balance.findById(otherTenant._id).lean())?.tokenCredits).toBe(999);
    expect(
      (await Transaction.findOne({ _id: (await op(stranded.operationId))?.transactionId }).lean())
        ?.tenantId,
    ).toBe('tenant-a');
  });
});

describe('listAppliedAdminBalanceAdjustments (audit reconciliation, #294)', () => {
  const since = () => new Date(Date.now() - 60_000);

  it("lists only the caller's applied operations, oldest decision first", async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 100 });
    const first = input(userId, 10);
    const second = input(userId, 20);
    const debit = input(userId, -1000);
    const otherCaller = input(userId, 5, { requestedBy: { id: 'someone-else' } });
    for (const request of [first, second, debit, otherCaller]) {
      await methods.applyAdminBalanceAdjustment(request);
    }

    const listed = await methods.listAppliedAdminBalanceAdjustments({
      requestedById: 'service-account',
      decidedSince: since(),
      limit: 10,
    });

    expect(listed.map((r) => r.operationId)).toEqual([first.operationId, second.operationId]);
    expect(listed[0]).toMatchObject({ state: 'applied', deltaCredits: 10, balanceAfter: 110 });
  });

  it('honours the window and the limit', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    const old = input(userId, 1);
    await methods.applyAdminBalanceAdjustment(old);
    await Operation.updateOne({ _id: old.operationId }, { decidedAt: new Date(0) });
    const recent = [input(userId, 2), input(userId, 3)];
    for (const request of recent) {
      await methods.applyAdminBalanceAdjustment(request);
    }

    const query = { requestedById: 'service-account', decidedSince: since() };
    expect(
      (await methods.listAppliedAdminBalanceAdjustments({ ...query, limit: 10 })).map(
        (r) => r.operationId,
      ),
    ).toEqual(recent.map((r) => r.operationId));
    expect(await methods.listAppliedAdminBalanceAdjustments({ ...query, limit: 1 })).toHaveLength(
      1,
    );
  });

  it("reads only the request tenant's operations", async () => {
    const userId = newUserId();
    const inA = input(userId, 4);
    const inB = input(userId, 6);
    for (const [tenantId, request] of [
      ['tenant-a', inA],
      ['tenant-b', inB],
    ] as const) {
      await tenantStorage.run({ tenantId }, async () => {
        await Balance.create({ user: userId, tokenCredits: 0 });
        await methods.applyAdminBalanceAdjustment(request);
      });
    }

    const listed = await tenantStorage.run({ tenantId: 'tenant-a' }, async () =>
      methods.listAppliedAdminBalanceAdjustments({
        requestedById: 'service-account',
        decidedSince: since(),
        limit: 10,
      }),
    );

    expect(listed.map((r) => r.operationId)).toEqual([inA.operationId]);
  });
});

describe('listAdminBalanceAuditRequesters (scheduled audit reconcile)', () => {
  const window = () => ({
    decidedSince: new Date(Date.now() - 60_000),
    decidedUntil: new Date(Date.now() + 60_000),
  });

  it('groups applied operations in the window by requester and counts what the outbox owes', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 1000 });
    const owed = input(userId, 1);
    const old = input(userId, 2);
    const requests = [
      owed,
      old,
      input(userId, 3),
      input(userId, 4, { requestedBy: { id: 'other-admin' } }),
      input(userId, -100_000),
    ];
    for (const request of requests) {
      await methods.applyAdminBalanceAdjustment(request);
    }
    await Operation.updateOne({ _id: owed.operationId }, { auditDue: true });
    await Operation.updateOne({ _id: old.operationId }, { decidedAt: new Date(0) });

    expect(await methods.listAdminBalanceAuditRequesters(window())).toEqual([
      { requestedById: 'other-admin', auditPending: 0 },
      { requestedById: 'service-account', auditPending: 1 },
    ]);
  });

  it('returns no requester for an empty window', async () => {
    const userId = newUserId();
    await Balance.create({ user: userId, tokenCredits: 0 });
    await methods.applyAdminBalanceAdjustment(input(userId, 1));

    expect(
      await methods.listAdminBalanceAuditRequesters({
        decidedSince: new Date(0),
        decidedUntil: new Date(1),
      }),
    ).toEqual([]);
  });

  it("reads only the request tenant's operations", async () => {
    const userId = newUserId();
    for (const [tenantId, requestedBy] of [
      ['tenant-a', 'admin-a'],
      ['tenant-b', 'admin-b'],
    ] as const) {
      await tenantStorage.run({ tenantId }, async () => {
        await Balance.create({ user: userId, tokenCredits: 0 });
        await methods.applyAdminBalanceAdjustment(
          input(userId, 1, { requestedBy: { id: requestedBy } }),
        );
      });
    }

    const listed = await tenantStorage.run({ tenantId: 'tenant-a' }, async () =>
      methods.listAdminBalanceAuditRequesters(window()),
    );

    expect(listed).toEqual([{ requestedById: 'admin-a', auditPending: 0 }]);
  });

  it('as system, spans every tenant of the database (the scheduled pass)', async () => {
    const userId = newUserId();
    for (const [tenantId, requestedBy] of [
      ['tenant-a', 'admin-a'],
      ['tenant-b', 'admin-b'],
    ] as const) {
      await tenantStorage.run({ tenantId }, async () => {
        await Balance.create({ user: userId, tokenCredits: 0 });
        await methods.applyAdminBalanceAdjustment(
          input(userId, 1, { requestedBy: { id: requestedBy } }),
        );
      });
    }

    expect(await runAsSystem(() => methods.listAdminBalanceAuditRequesters(window()))).toEqual([
      { requestedById: 'admin-a', auditPending: 0 },
      { requestedById: 'admin-b', auditPending: 0 },
    ]);
  });
});
