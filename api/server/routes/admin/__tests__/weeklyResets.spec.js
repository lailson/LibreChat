const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { randomUUID } = require('node:crypto');
const { weeklyBalanceSchema, weekWindow } = require('librechat-data-provider');
const { logger, SystemCapabilities } = require('@librechat/data-schemas');
const { MongoMemoryServer } = require('mongodb-memory-server');

/**
 * /api/admin/weekly-resets over a real in-memory Mongo: real capability middleware, real
 * resetWindow/getWeeklyReset/recordAuditEntry and the real policy resolver, injected as at boot.
 * Only authentication and the app config are mocked.
 */
const auth = { id: '', role: 'ADMIN' };
/** Literal on purpose: jest hoists consts read by mock factories above their neighbors. */
const appConfig = {
  balance: {
    enabled: true,
    weekly: { enabled: true, general: 100, premium: 50, maxResetsPerWeek: 1 },
  },
};
const baseWeekly = { ...appConfig.balance.weekly };

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) => {
    if (!auth.id) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    req.user = { id: auth.id, _id: auth.id, role: auth.role, email: `${auth.role}@teste.local` };
    next();
  },
}));

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn(async () => appConfig),
}));

const dbModels = require('~/db/models');
const db = require('~/models');

logger.silent = true;

const BASE = '/api/admin/weekly-resets';
const policy = () => weeklyBalanceSchema.parse(appConfig.balance.weekly);
const currentWindow = () => {
  const { tz, weekday, hour } = policy().reset;
  return weekWindow(new Date(), tz, weekday, hour).windowStart;
};

let mongoServer;
let app;
let User, Balance, Transaction, SystemGrant, AuditLog;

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

const body = (userId, over = {}) => ({
  operationId: randomUUID(),
  userId: userId.toString(),
  bar: 'general',
  reason: 'pedido aprovado pelo suporte',
  actor: { email: 'operador@capybaralabs.com.br' },
  ...over,
});

const consume = (user, amount) =>
  db.updateBalance({
    user: user.toString(),
    incrementValue: -amount,
    weekly: { policy: policy() },
  });

const stored = (user) => Balance.findOne({ user }).select('+weekly +pendingWeeklyResets').lean();

/** A target with 700 extra credits and `used` general consumption this week. */
const funded = async (used = 40) => {
  const target = await createUser();
  await Balance.create({ user: target._id, tokenCredits: 700 });
  if (used) {
    await consume(target._id, used);
  }
  return target;
};

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  ({ User, Balance, Transaction, SystemGrant, AuditLog } = dbModels);

  /** The same injection api/server/index.js performs at startup. */
  const { createWeeklyResetResolvers } = require('@librechat/api');
  const { getAppConfig } = require('~/server/services/Config');
  db.setWeeklyResetResolvers(
    createWeeklyResetResolvers({
      getAppConfig,
      findUserScope: (id) => db.findUser({ _id: id }, 'role tenantId'),
    }),
  );

  app = express();
  app.use(express.json());
  app.use(BASE, require('../weeklyResets'));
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
    AuditLog.collection.deleteMany({}),
  ]);
  await grant('ADMIN', Object.values(SystemCapabilities));
  appConfig.balance = { enabled: true, weekly: { ...baseWeekly } };
  auth.role = 'ADMIN';
  auth.id = (await createUser({ role: 'ADMIN' }))._id.toString();
});

describe('authorization', () => {
  it('401 without a credential, and nothing changes', async () => {
    const target = await funded();
    auth.id = '';
    expect((await request(app).post(BASE).send(body(target._id))).status).toBe(401);
    expect((await request(app).get(`${BASE}/capabilities`)).status).toBe(401);
    expect((await stored(target._id)).weekly.used.general).toBe(40);
  });

  it('403 without ACCESS_ADMIN, even with MANAGE_BALANCES', async () => {
    const target = await funded();
    auth.role = 'USER';
    await grant('USER', [SystemCapabilities.MANAGE_BALANCES]);
    expect((await request(app).post(BASE).send(body(target._id))).status).toBe(403);
    expect((await request(app).get(`${BASE}/capabilities`)).status).toBe(403);
    expect((await stored(target._id)).weekly.used.general).toBe(40);
  });

  it('READ_BALANCES reads receipts but cannot reset', async () => {
    const target = await funded();
    auth.role = 'AUDITOR';
    await grant('AUDITOR', [SystemCapabilities.ACCESS_ADMIN, SystemCapabilities.READ_BALANCES]);
    expect((await request(app).post(BASE).send(body(target._id))).status).toBe(403);
    const missing = await request(app).get(`${BASE}/${target._id}/${randomUUID()}`);
    expect(missing.status).toBe(404);
    expect((await stored(target._id)).weekly.used.general).toBe(40);
  });
});

describe('POST /', () => {
  it('resets the bar, keeps tokenCredits and returns the receipt', async () => {
    const target = await funded();
    const payload = body(target._id);
    const res = await request(app).post(BASE).send(payload);

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      operationId: payload.operationId,
      userId: target._id.toString(),
      bar: 'general',
      applied: true,
      actor: auth.id,
      reason: payload.reason,
      windowStart: currentWindow().toISOString(),
      resetAt: expect.any(String),
      resetsThisWeek: 1,
      replayed: false,
    });
    const record = await stored(target._id);
    expect(record.weekly.used.general).toBe(0);
    expect(record.tokenCredits).toBe(700);
  });

  it('the same operationId returns the same receipt and resets only once', async () => {
    const target = await funded();
    const payload = body(target._id);
    const first = await request(app).post(BASE).send(payload);
    await consume(target._id, 15);
    const replay = await request(app).post(BASE).send(payload);

    expect(replay.status).toBe(200);
    expect(replay.body).toEqual({ ...first.body, replayed: true });
    expect((await stored(target._id)).weekly.used.general).toBe(15);
    const get = await request(app).get(`${BASE}/${target._id}/${payload.operationId}`);
    expect(get.status).toBe(200);
    const { replayed: _replayed, ...receipt } = first.body;
    expect(get.body).toEqual(receipt);
  });

  it('the same operationId with another body is OPERATION_CONFLICT', async () => {
    const target = await funded();
    const payload = body(target._id);
    await request(app).post(BASE).send(payload);
    for (const change of [{ bar: 'both' }, { reason: 'outro motivo qualquer' }]) {
      const res = await request(app)
        .post(BASE)
        .send({ ...payload, ...change });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('OPERATION_CONFLICT');
    }
  });

  it('scopes operationId per user: one batch id resets every member once', async () => {
    const members = [await funded(), await funded(30)];
    const operationId = randomUUID();
    for (const member of members) {
      const res = await request(app).post(BASE).send(body(member._id, { operationId }));
      expect(res.status).toBe(201);
    }
    for (const member of members) {
      const res = await request(app).post(BASE).send(body(member._id, { operationId }));
      expect(res.status).toBe(200);
      expect((await stored(member._id)).weekly.used.general).toBe(0);
    }
  });

  it('refuses beyond maxResetsPerWeek with RESET_LIMIT_REACHED', async () => {
    const target = await funded();
    expect((await request(app).post(BASE).send(body(target._id))).status).toBe(201);
    await consume(target._id, 9);
    const res = await request(app).post(BASE).send(body(target._id));

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('RESET_LIMIT_REACHED');
    expect((await stored(target._id)).weekly.used.general).toBe(9);
  });

  it('refuses a stale expectedWindowStart with WINDOW_MISMATCH', async () => {
    const target = await funded();
    const lastWeek = new Date(currentWindow().getTime() - 7 * 86400000);
    const stale = await request(app)
      .post(BASE)
      .send(body(target._id, { expectedWindowStart: lastWeek.toISOString() }));

    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('WINDOW_MISMATCH');
    expect((await stored(target._id)).weekly.used.general).toBe(40);

    const fresh = await request(app)
      .post(BASE)
      .send(body(target._id, { expectedWindowStart: currentWindow().toISOString() }));
    expect(fresh.status).toBe(201);
  });

  it("a reset granted last week does not zero this week's usage", async () => {
    const target = await funded();
    const payload = body(target._id);
    await request(app).post(BASE).send(payload);
    const lastWeek = new Date(currentWindow().getTime() - 7 * 86400000);
    await Balance.updateOne(
      { user: target._id },
      { $set: { 'weekly.windowStart': lastWeek, 'weekly.used.general': 80 } },
    );
    await consume(target._id, 25);

    const replay = await request(app).post(BASE).send(payload);
    expect(replay.status).toBe(200);
    expect((await stored(target._id)).weekly.used.general).toBe(25);
  });

  it('WEEKLY_DISABLED for a tenant without weekly', async () => {
    const target = await funded(0);
    appConfig.balance = { enabled: true };
    const res = await request(app).post(BASE).send(body(target._id));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('WEEKLY_DISABLED');
    expect((await request(app).get(`${BASE}/capabilities`)).body).toEqual({
      version: 1,
      weeklyEnabled: false,
    });
  });

  it('USER_NOT_FOUND and INVALID_BAR are final 4xx', async () => {
    const missing = await request(app).post(BASE).send(body(new mongoose.Types.ObjectId()));
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('USER_NOT_FOUND');
    const target = await funded();
    const bar = await request(app)
      .post(BASE)
      .send(body(target._id, { bar: 'extra' }));
    expect(bar.status).toBe(400);
    expect(bar.body.code).toBe('INVALID_BAR');
    expect(
      (
        await request(app)
          .post(BASE)
          .send(body(target._id, { operationId: 'x' }))
      ).body.code,
    ).toBe('INVALID_REQUEST');
  });

  it('a user without a balance gets a no-op receipt and the balance admission would create', async () => {
    appConfig.balance = { ...appConfig.balance, startBalance: 2500 };
    const target = await createUser();
    const res = await request(app).post(BASE).send(body(target._id));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ applied: false, resetsThisWeek: 0 });
    expect(await Balance.find({ user: target._id }).lean()).toMatchObject([{ tokenCredits: 2500 }]);
  });

  it('audits who, when, bar, reason and operationId once per operation', async () => {
    const target = await funded();
    const payload = body(target._id);
    const first = await request(app).post(BASE).send(payload);
    await request(app).post(BASE).send(payload);

    const entries = await AuditLog.find({ action: 'balance.weekly_reset' }).lean();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      category: 'balance',
      outcome: 'success',
      actor: { type: 'user', id: auth.id },
      target: { type: 'user', id: target._id.toString() },
      metadata: {
        operationId: payload.operationId,
        bar: 'general',
        reason: payload.reason,
        resetAt: first.body.resetAt,
        windowStart: first.body.windowStart,
        onBehalfOf: 'operador@capybaralabs.com.br',
      },
    });
  });

  it('a reset racing concurrent consumption loses and duplicates nothing', async () => {
    appConfig.balance.weekly = { ...baseWeekly, general: 10000 };
    const target = await funded(1);
    const [res] = await Promise.all([
      request(app).post(BASE).send(body(target._id)),
      ...Array.from({ length: 10 }, () => consume(target._id, 7)),
    ]);
    expect(res.status).toBe(201);
    const used = (await stored(target._id)).weekly.used.general;
    expect(used % 7).toBe(0);
    expect(used).toBeLessThanOrEqual(70);
    expect((await stored(target._id)).tokenCredits).toBe(700);
  });
});

describe('GET /capabilities', () => {
  it('reports the policy ceiling and the current window', async () => {
    const res = await request(app).get(`${BASE}/capabilities`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      version: 1,
      weeklyEnabled: true,
      maxResetsPerWeek: 1,
      timezone: 'America/Fortaleza',
      windowStart: currentWindow().toISOString(),
    });
  });
});
