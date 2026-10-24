const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { randomUUID, createHash } = require('node:crypto');
const { logger, SystemCapabilities } = require('@librechat/data-schemas');
const { MongoMemoryServer } = require('mongodb-memory-server');

/**
 * /api/admin/balance-adjustments over a real in-memory Mongo (standalone, like production):
 * capability gates, the HTTP status contract and the exactly-once guarantee end to end.
 * Only authentication and the app config are mocked; grants are seeded the way
 * seedSystemGrants does it, so the capability middleware runs for real.
 */
const auth = { id: '', role: 'ADMIN' };
const appConfig = { balance: { enabled: true } };

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) => {
    req.user = { id: auth.id, _id: auth.id, role: auth.role, email: `${auth.role}@teste.local` };
    next();
  },
}));

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn(async () => appConfig),
}));

const dbModels = require('~/db/models');

logger.silent = true;

const BASE = '/api/admin/balance-adjustments';
const ACTOR = { email: 'operador@capybaralabs.com.br', name: 'Operador' };

let mongoServer;
let app;
let User, Balance, Transaction, SystemGrant, AdminBalanceOperation, AuditLog;

const createUser = (over = {}) =>
  User.create({
    email: `u-${new mongoose.Types.ObjectId()}@teste.local`,
    name: 'Usuário',
    provider: 'local',
    role: 'USER',
    ...over,
  });

const grant = (role, capabilities) =>
  SystemGrant.insertMany(
    capabilities.map((capability) => ({
      principalType: 'role',
      principalId: role,
      capability,
      grantedAt: new Date(),
    })),
  );

const body = (userId, deltaCredits, over = {}) => ({
  operationId: randomUUID(),
  userId: userId.toString(),
  deltaCredits,
  reason: 'manual adjustment',
  actor: ACTOR,
  ...over,
});

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  ({ User, Balance, Transaction, SystemGrant, AdminBalanceOperation, AuditLog } = dbModels);

  app = express();
  app.use(express.json());
  app.use(BASE, require('../balanceAdjustments'));
  app.use('/api/balance', require('../../balance'));
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    Balance.deleteMany({}),
    Transaction.deleteMany({}),
    SystemGrant.deleteMany({}),
    AdminBalanceOperation.deleteMany({}),
    AuditLog.collection.deleteMany({}),
  ]);
  await grant('ADMIN', Object.values(SystemCapabilities));
  appConfig.balance = { enabled: true };
  auth.role = 'ADMIN';
  auth.id = (await createUser({ role: 'ADMIN' }))._id.toString();
});

describe('capability gates', () => {
  it('403 on every route without ACCESS_ADMIN', async () => {
    auth.role = 'USER';
    await grant('USER', [SystemCapabilities.MANAGE_BALANCES]);
    const target = await createUser();
    await Balance.create({ user: target._id, tokenCredits: 10 });

    expect((await request(app).get(`${BASE}/capabilities`)).status).toBe(403);
    expect((await request(app).get(`${BASE}/${randomUUID()}`)).status).toBe(403);
    expect((await request(app).post(BASE).send(body(target._id, 5))).status).toBe(403);
    expect((await Balance.findOne({ user: target._id }).lean()).tokenCredits).toBe(10);
  });

  it('ACCESS_ADMIN + READ_BALANCES reads but cannot adjust', async () => {
    auth.role = 'AUDITOR';
    await grant('AUDITOR', [SystemCapabilities.ACCESS_ADMIN, SystemCapabilities.READ_BALANCES]);
    const target = await createUser();
    await Balance.create({ user: target._id, tokenCredits: 10 });

    expect((await request(app).get(`${BASE}/capabilities`)).status).toBe(200);
    expect((await request(app).get(`${BASE}/${randomUUID()}`)).status).toBe(404);
    expect((await request(app).post(BASE).send(body(target._id, 5))).status).toBe(403);
    expect(await AdminBalanceOperation.countDocuments()).toBe(0);
  });

  it('ACCESS_ADMIN + MANAGE_BALANCES adjusts and, by implication, reads', async () => {
    auth.role = 'FINANCE';
    await grant('FINANCE', [SystemCapabilities.ACCESS_ADMIN, SystemCapabilities.MANAGE_BALANCES]);
    const target = await createUser();
    await Balance.create({ user: target._id, tokenCredits: 10 });
    const payload = body(target._id, 5);

    expect((await request(app).post(BASE).send(payload)).status).toBe(201);
    expect((await request(app).get(`${BASE}/${payload.operationId}`)).status).toBe(200);
  });
});

describe('GET /capabilities', () => {
  it('reports support, the balance switch and the ceiling', async () => {
    const enabled = await request(app).get(`${BASE}/capabilities`);
    expect(enabled.status).toBe(200);
    expect(enabled.body).toEqual({ version: 1, balanceEnabled: true, maxDeltaCredits: 100000000 });

    appConfig.balance = { enabled: false };
    const disabled = await request(app).get(`${BASE}/capabilities`);
    expect(disabled.body.balanceEnabled).toBe(false);
  });
});

describe('POST / and GET /:operationId', () => {
  it('follows the canary script: apply, replay, conflict, debit to zero, refuse, read back', async () => {
    const target = await createUser({ email: 'cliente@teste.local' });
    await Balance.create({ user: target._id, tokenCredits: 100 });

    const credit = body(target._id, 1);
    const applied = await request(app).post(BASE).send(credit);
    expect(applied.status).toBe(201);
    expect(applied.body).toMatchObject({
      operationId: credit.operationId,
      state: 'applied',
      replayed: false,
      user: { id: target._id.toString(), email: 'cliente@teste.local' },
      balanceBefore: 100,
      balanceAfter: 101,
      ledgerRecorded: true,
      requestedBy: { id: auth.id, email: 'ADMIN@teste.local' },
      onBehalfOf: ACTOR,
      replays: [],
    });

    const firstCaller = auth.id;
    auth.id = (await createUser({ role: 'ADMIN' }))._id.toString();
    const replay = await request(app)
      .post(BASE)
      .send({ ...credit, actor: undefined });
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({
      state: 'applied',
      replayed: true,
      balanceAfter: 101,
      requestedBy: { id: firstCaller },
      replays: [{ requestedBy: { id: auth.id }, onBehalfOf: null }],
    });

    const conflict = await request(app)
      .post(BASE)
      .send({ ...credit, deltaCredits: 2 });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('OPERATION_CONFLICT');

    const toZero = await request(app).post(BASE).send(body(target._id, -101));
    expect(toZero.status).toBe(201);
    expect(toZero.body.balanceAfter).toBe(0);

    const refused = body(target._id, -1);
    const insufficient = await request(app).post(BASE).send(refused);
    expect(insufficient.status).toBe(422);
    expect(insufficient.body).toMatchObject({
      code: 'INSUFFICIENT_BALANCE',
      state: 'rejected',
      replayed: false,
      tokenCredits: 0,
      reservedCredits: 0,
      available: 0,
      error: 'Debit exceeds the available balance (balance 0, reserved 0); nothing was debited',
    });
    const refusedAgain = await request(app).post(BASE).send(refused);
    expect(refusedAgain.status).toBe(422);
    expect(refusedAgain.body).toMatchObject({
      code: 'INSUFFICIENT_BALANCE',
      state: 'rejected',
      replayed: true,
    });

    const read = await request(app).get(`${BASE}/${credit.operationId}`);
    expect(read.status).toBe(200);
    const { replayed: _replayed, ...stored } = replay.body;
    expect(read.body).toEqual(stored);

    expect(await Transaction.countDocuments({ _id: applied.body.transactionId })).toBe(1);
    expect(await Transaction.countDocuments({ user: target._id })).toBe(2);
    expect((await Balance.findOne({ user: target._id }).lean()).tokenCredits).toBe(0);
  });

  it('accepts the target by email', async () => {
    const target = await createUser({ email: 'por-email@teste.local' });
    await Balance.create({ user: target._id, tokenCredits: 0 });

    const response = await request(app)
      .post(BASE)
      .send(body(target._id, 7, { userId: undefined, email: 'POR-EMAIL@teste.local' }));

    expect(response.status).toBe(201);
    expect(response.body.user.id).toBe(target._id.toString());
  });

  it('an existing operation replays with balance disabled and the user deleted', async () => {
    const target = await createUser();
    await Balance.create({ user: target._id, tokenCredits: 10 });
    const payload = body(target._id, 5);
    expect((await request(app).post(BASE).send(payload)).status).toBe(201);

    appConfig.balance = { enabled: false };
    await User.deleteOne({ _id: target._id });
    const replay = await request(app).post(BASE).send(payload);

    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ state: 'applied', replayed: true, balanceAfter: 15 });
    expect((await request(app).post(BASE).send(body(target._id, 5))).status).toBe(409);
  });

  it('writes one hash-chained audit entry per decision', async () => {
    const target = await createUser();
    await Balance.create({ user: target._id, tokenCredits: 10 });
    const credit = body(target._id, 5);
    await request(app).post(BASE).send(credit);
    await request(app).post(BASE).send(credit);
    await request(app).post(BASE).send(body(target._id, -100));

    const entries = await AuditLog.find({ action: 'balance.adjusted' }).sort({ seq: 1 }).lean();
    expect(entries.map((e) => e.outcome)).toEqual(['success', 'denied']);
    expect(entries[0]).toMatchObject({
      category: 'balance',
      actor: { type: 'user', id: auth.id },
      target: { type: 'user', id: target._id.toString() },
      metadata: { operationId: credit.operationId, deltaCredits: 5 },
    });
  });

  it('a userId in upper case replays the same operation', async () => {
    const target = await createUser();
    await Balance.create({ user: target._id, tokenCredits: 0 });
    const payload = body(target._id, 3);
    expect((await request(app).post(BASE).send(payload)).status).toBe(201);

    const upper = await request(app)
      .post(BASE)
      .send({ ...payload, userId: target._id.toString().toUpperCase() });

    expect(upper.status).toBe(200);
    expect(upper.body).toMatchObject({ replayed: true, balanceAfter: 3 });
  });

  it('an e-mail replay follows the user, not the e-mail snapshot', async () => {
    const target = await createUser({ email: 'antigo@teste.local' });
    const other = await createUser({ email: 'outro@teste.local' });
    await Balance.create({ user: target._id, tokenCredits: 0 });
    const payload = body(target._id, 3);
    expect((await request(app).post(BASE).send(payload)).status).toBe(201);
    await User.updateOne({ _id: target._id }, { $set: { email: 'novo@teste.local' } });

    const { userId: _userId, ...byEmail } = payload;
    const renamed = await request(app)
      .post(BASE)
      .send({ ...byEmail, email: 'novo@teste.local' });
    const someoneElse = await request(app)
      .post(BASE)
      .send({ ...byEmail, email: other.email });

    expect(renamed.status).toBe(200);
    expect(someoneElse.status).toBe(409);
    expect(someoneElse.body.code).toBe('OPERATION_CONFLICT');
  });

  /** A pending operation as a crash right after insertion leaves it. */
  const insertPendingOp = (payload, target, balance) =>
    AdminBalanceOperation.create({
      _id: payload.operationId,
      user: target._id,
      balanceId: balance._id,
      deltaCredits: payload.deltaCredits,
      reason: payload.reason,
      requestedBy: { id: auth.id },
      /** Same formula as `adminBalanceRequestHash` in data-schemas. */
      requestHash: createHash('sha256')
        .update(
          JSON.stringify({
            userId: target._id.toString(),
            deltaCredits: payload.deltaCredits,
            reason: payload.reason,
          }),
        )
        .digest('hex'),
      state: 'pending',
      transactionId: new mongoose.Types.ObjectId(),
      nextAttemptAt: new Date(),
    });

  it('a persisted pending operation is not gated again: it converges with balance off', async () => {
    const target = await createUser();
    const balance = await Balance.create({ user: target._id, tokenCredits: 0 });
    const payload = body(target._id, 4);
    await insertPendingOp(payload, target, balance);

    appConfig.balance = { enabled: false };
    const applied = await request(app).post(BASE).send(payload);

    expect(applied.status).toBe(201);
    expect(applied.body).toMatchObject({ state: 'applied', balanceAfter: 4, replayed: false });
  });

  it('GET with READ_BALANCES only never writes; an undecided POST is 503 with Retry-After', async () => {
    const target = await createUser();
    const balance = await Balance.create({ user: target._id, tokenCredits: 10 });
    const payload = body(target._id, 5);
    await insertPendingOp(payload, target, balance);

    auth.role = 'AUDITOR';
    await grant('AUDITOR', [SystemCapabilities.ACCESS_ADMIN, SystemCapabilities.READ_BALANCES]);
    const before = await AdminBalanceOperation.findById(payload.operationId).lean();
    const read = await request(app).get(`${BASE}/${payload.operationId}`);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ state: 'pending', ledgerRecorded: false });
    expect(await AdminBalanceOperation.findById(payload.operationId).lean()).toEqual(before);

    auth.role = 'ADMIN';
    jest.spyOn(Balance, 'findOne').mockImplementation(() => {
      throw new Error('balance unreachable');
    });
    const undecided = await request(app).post(BASE).send(payload);
    expect(undecided.status).toBe(503);
    expect(undecided.headers['retry-after']).toBe('2');
    expect(undecided.body.code).toBe('OUTCOME_UNKNOWN');
    jest.restoreAllMocks();

    const converged = await request(app).post(BASE).send(payload);
    expect(converged.status).toBe(201);
    expect(converged.body).toMatchObject({ state: 'applied', ledgerRecorded: true });
  });

  it('a config failure before anything is written is 503 SERVICE_UNAVAILABLE', async () => {
    const target = await createUser();
    await Balance.create({ user: target._id, tokenCredits: 10 });
    const { getAppConfig } = require('~/server/services/Config');
    getAppConfig.mockRejectedValueOnce(new Error('config store down'));
    const payload = body(target._id, 5);

    const failed = await request(app).post(BASE).send(payload);

    expect(failed.status).toBe(503);
    expect(failed.headers['retry-after']).toBe('2');
    expect(failed.body.code).toBe('SERVICE_UNAVAILABLE');
    expect(await AdminBalanceOperation.countDocuments()).toBe(0);
    const retried = await request(app).post(BASE).send(payload);
    expect(retried.status).toBe(201);
  });

  it('a ledger still being written is a success with ledgerRecorded:false', async () => {
    const target = await createUser();
    await Balance.create({ user: target._id, tokenCredits: 10 });
    jest.spyOn(Transaction, 'create').mockRejectedValueOnce(new Error('ledger down'));

    const response = await request(app).post(BASE).send(body(target._id, 5));

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ state: 'applied', ledgerRecorded: false });
  });

  it('an operation whose balance was deleted is 409 OPERATION_VOID, also on replay', async () => {
    const target = await createUser();
    const balance = await Balance.create({ user: target._id, tokenCredits: 10 });
    const payload = body(target._id, 5);
    await insertPendingOp(payload, target, balance);
    await Balance.deleteOne({ _id: balance._id });

    const first = await request(app).post(BASE).send(payload);
    const replay = await request(app).post(BASE).send(payload);

    expect(first.status).toBe(409);
    expect(first.body).toMatchObject({ code: 'OPERATION_VOID', voidReason: 'BALANCE_DELETED' });
    expect(replay.status).toBe(409);
    expect(replay.body).toMatchObject({ code: 'OPERATION_VOID', replayed: true });
  });

  it('409 MULTIPLE_BALANCES for a user with two balance documents, nothing written', async () => {
    const target = await createUser();
    await Balance.create({ user: target._id, tokenCredits: 10 });
    await Balance.create({ user: target._id, tokenCredits: 20 });

    const response = await request(app).post(BASE).send(body(target._id, 5));

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('MULTIPLE_BALANCES');
    expect(await AdminBalanceOperation.countDocuments()).toBe(0);
  });

  it('ten simultaneous POSTs of one operation apply it once', async () => {
    const target = await createUser();
    await Balance.create({ user: target._id, tokenCredits: 1000 });
    const payload = body(target._id, -250);

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => request(app).post(BASE).send(payload)),
    );

    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    for (const response of responses) {
      expect([200, 201]).toContain(response.status);
      expect(response.body).toMatchObject({ state: 'applied', balanceAfter: 750 });
    }
    expect((await Balance.findOne({ user: target._id }).lean()).tokenCredits).toBe(750);
    expect(await Transaction.countDocuments({ user: target._id })).toBe(1);
  });

  it('writes nothing for 400, BALANCE_DISABLED, USER_NOT_FOUND and BALANCE_NOT_INITIALIZED', async () => {
    const target = await createUser();
    await Balance.create({ user: target._id, tokenCredits: 10 });
    const withoutBalance = await createUser();

    const invalid = await request(app)
      .post(BASE)
      .send(body(target._id, 5, { reason: 'abc' }));
    expect(invalid.status).toBe(400);

    const unknownUser = await request(app).post(BASE).send(body(new mongoose.Types.ObjectId(), 5));
    expect(unknownUser.status).toBe(404);
    expect(unknownUser.body.code).toBe('USER_NOT_FOUND');

    const notInitialized = await request(app).post(BASE).send(body(withoutBalance._id, 5));
    expect(notInitialized.status).toBe(409);
    expect(notInitialized.body.code).toBe('BALANCE_NOT_INITIALIZED');

    appConfig.balance = { enabled: false };
    const disabled = await request(app).post(BASE).send(body(target._id, 5));
    expect(disabled.status).toBe(409);
    expect(disabled.body.code).toBe('BALANCE_DISABLED');

    expect(await AdminBalanceOperation.countDocuments()).toBe(0);
    expect(await Balance.countDocuments({ user: withoutBalance._id })).toBe(0);
    expect((await Balance.findOne({ user: target._id }).lean()).tokenCredits).toBe(10);
  });

  it('GET answers 404 OPERATION_NOT_FOUND for an unknown id', async () => {
    const response = await request(app).get(`${BASE}/${randomUUID()}`);
    expect(response.status).toBe(404);
    expect(response.body.code).toBe('OPERATION_NOT_FOUND');
  });
});

describe('GET / (audit reconciliation, #294)', () => {
  const since = () => new Date(Date.now() - 60_000).toISOString();

  it("lists the caller's applied operations; READ_BALANCES suffices, ACCESS_ADMIN alone does not", async () => {
    const target = await createUser();
    await Balance.create({ user: target._id, tokenCredits: 10 });
    const mine = body(target._id, 5);
    expect((await request(app).post(BASE).send(mine)).status).toBe(201);
    expect((await request(app).post(BASE).send(body(target._id, -1000))).status).toBe(422);
    const adminId = auth.id;
    auth.id = (await createUser({ role: 'ADMIN' }))._id.toString();
    expect((await request(app).post(BASE).send(body(target._id, 7))).status).toBe(201);
    auth.id = adminId;

    const listed = await request(app).get(BASE).query({ decidedSince: since() });
    expect(listed.status).toBe(200);
    expect(listed.body.operations.map((op) => op.operationId)).toEqual([mine.operationId]);
    expect(listed.body.operations[0]).toMatchObject({ state: 'applied', deltaCredits: 5 });

    expect((await request(app).get(BASE)).status).toBe(400);

    auth.role = 'VIEWER';
    await grant('VIEWER', [SystemCapabilities.ACCESS_ADMIN]);
    expect((await request(app).get(BASE).query({ decidedSince: since() })).status).toBe(403);
  });
});

describe('GET /api/balance', () => {
  it('never serves the adjustment markers', async () => {
    const target = await createUser();
    await Balance.create({ user: target._id, tokenCredits: 40 });
    expect((await request(app).post(BASE).send(body(target._id, 2))).status).toBe(201);
    expect(
      (await Balance.findOne({ user: target._id }).select('+adminOps').lean()).adminOps,
    ).toHaveLength(1);

    auth.id = target._id.toString();
    auth.role = 'USER';
    const response = await request(app).get('/api/balance');

    expect(response.status).toBe(200);
    expect(response.body.tokenCredits).toBe(42);
    expect(response.body).not.toHaveProperty('adminOps');
  });
});
