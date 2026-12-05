const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { weeklyBalanceSchema, weekWindow } = require('librechat-data-provider');
const { logger, SystemCapabilities } = require('@librechat/data-schemas');
const { MongoMemoryServer } = require('mongodb-memory-server');

/**
 * /api/admin/weekly-usage over a real in-memory Mongo: real capability middleware and the real
 * balance/group methods, injected as at boot. Only authentication and the app config are mocked.
 * Every user and value here is synthetic.
 */
const auth = { id: '', role: 'ADMIN' };
/** Literal on purpose: jest hoists consts read by mock factories above their neighbors. */
const appConfig = {
  balance: { enabled: true, weekly: { enabled: true, general: 100, premium: 50 } },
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

const BASE = '/api/admin/weekly-usage';
const currentWindow = () => {
  const { tz, weekday, hour } = weeklyBalanceSchema.parse(appConfig.balance.weekly).reset;
  return weekWindow(new Date(), tz, weekday, hour).windowStart;
};

let mongoServer;
let app;
let User, Balance, SystemGrant, Group;

const createUser = (over = {}) =>
  User.create({
    email: `u-${new mongoose.Types.ObjectId()}@teste.local`,
    name: 'Usuário sintético',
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

const consume = (user, amount) =>
  db.updateBalance({
    user: user.toString(),
    incrementValue: -amount,
    weekly: { policy: weeklyBalanceSchema.parse(appConfig.balance.weekly) },
  });

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  ({ User, Balance, SystemGrant, Group } = dbModels);
  app = express();
  app.use(express.json());
  app.use(BASE, require('../weeklyUsage'));
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    Balance.deleteMany({}),
    SystemGrant.deleteMany({}),
    Group.deleteMany({}),
  ]);
  await grant('ADMIN', Object.values(SystemCapabilities));
  appConfig.balance = { enabled: true, weekly: { ...baseWeekly } };
  auth.role = 'ADMIN';
  auth.id = (await createUser({ role: 'ADMIN' }))._id.toString();
});

describe('authorization', () => {
  it('401 without a credential', async () => {
    const target = await createUser();
    auth.id = '';
    expect((await request(app).get(`${BASE}/${target._id}`)).status).toBe(401);
  });

  it('403 without ACCESS_ADMIN, even with READ_BALANCES', async () => {
    const target = await createUser();
    auth.role = 'USER';
    await grant('USER', [SystemCapabilities.READ_BALANCES]);
    expect((await request(app).get(`${BASE}/${target._id}`)).status).toBe(403);
  });

  it('403 with ACCESS_ADMIN but without READ_BALANCES', async () => {
    const target = await createUser();
    auth.role = 'SUPPORT';
    await grant('SUPPORT', [SystemCapabilities.ACCESS_ADMIN, SystemCapabilities.READ_USERS]);
    expect((await request(app).get(`${BASE}/${target._id}`)).status).toBe(403);
  });

  it('a user cannot read their own raw usage through the admin route', async () => {
    const self = await createUser();
    auth.role = 'USER';
    auth.id = self._id.toString();
    expect((await request(app).get(`${BASE}/${self._id}`)).status).toBe(403);
  });

  it('ACCESS_ADMIN + READ_BALANCES reads', async () => {
    const target = await createUser();
    auth.role = 'AUDITOR';
    await grant('AUDITOR', [SystemCapabilities.ACCESS_ADMIN, SystemCapabilities.READ_BALANCES]);
    expect((await request(app).get(`${BASE}/${target._id}`)).status).toBe(200);
  });
});

describe('reading', () => {
  it('returns settled usage, the window and extra credits, and writes nothing', async () => {
    const target = await createUser();
    await Balance.create({ user: target._id, tokenCredits: 700 });
    await consume(target._id, 40);
    const before = await Balance.findOne({ user: target._id }).select('+weekly').lean();

    const res = await request(app).get(`${BASE}/${target._id}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      state: 'ok',
      userId: target._id.toString(),
      window: { windowStart: currentWindow().toISOString(), rolledOver: false },
      bars: {
        general: { used: 40, reserved: 0, limit: 100, pctUsed: 40, unavailable: false },
        premium: { used: 0, limit: 50 },
      },
      extra: { available: 700, appliesTo: 'general' },
    });
    const after = await Balance.findOne({ user: target._id }).select('+weekly').lean();
    expect(after).toEqual(before);
  });

  it('reports a user who never used the app without creating a balance', async () => {
    const target = await createUser();
    const res = await request(app).get(`${BASE}/${target._id}`);
    expect(res.body).toMatchObject({ state: 'no_balance', limits: { source: 'policy' } });
    expect(await Balance.countDocuments({ user: target._id })).toBe(0);
  });

  it('reports disabled weekly limits explicitly', async () => {
    const target = await createUser();
    appConfig.balance = { enabled: true, weekly: { enabled: false } };
    expect((await request(app).get(`${BASE}/${target._id}`)).body.state).toBe('weekly_disabled');
    appConfig.balance = { enabled: false };
    expect((await request(app).get(`${BASE}/${target._id}`)).body.state).toBe('balance_disabled');
  });

  it('resolves group limits without syncing the snapshot', async () => {
    const target = await createUser();
    appConfig.balance = {
      enabled: true,
      weekly: { ...baseWeekly, groups: { vip: { general: 900, premium: 60 } } },
    };
    await Group.create({ name: 'vip', source: 'local', memberIds: [target._id.toString()] });
    await Balance.create({
      user: target._id,
      tokenCredits: 0,
      weeklyLimit: { general: 100, premium: 50 },
    });

    const res = await request(app).get(`${BASE}/${target._id}`);

    expect(res.body.limits).toEqual({
      source: 'snapshot',
      current: { general: 900, premium: 60 },
      snapshotStale: true,
    });
    const stored = await Balance.findOne({ user: target._id }).lean();
    expect(stored.weeklyLimit).toEqual({ general: 100, premium: 50 });
  });

  it('reads the bar from the balance, never rebuilding it from transactions', async () => {
    const target = await createUser();
    await Balance.create({ user: target._id, tokenCredits: 0 });
    await consume(target._id, 30);
    await Balance.updateOne({ user: target._id }, { $set: { 'weekly.used.general': 0 } });
    const res = await request(app).get(`${BASE}/${target._id}`);
    expect(res.body.bars.general).toMatchObject({ used: 0, pctUsed: 0 });
  });

  /**
   * The stored counters are stale on purpose (999): the read must recompute live holds from
   * the reservations, drop the expired one, and still write nothing.
   */
  it('projects live holds from the reservations, drops expired ones, and writes nothing', async () => {
    const target = await createUser();
    const windowStart = currentWindow();
    await Balance.create({
      user: target._id,
      tokenCredits: 1000,
      reservedCredits: 999,
      weeklyLimit: { general: 100, premium: 50 },
      weekly: {
        windowStart,
        used: { general: 40, premium: 10 },
        reserved: { general: 999, premium: 999 },
        resets: [],
      },
      reservations: [
        {
          id: 'live-hold',
          amount: 100,
          expiresAt: new Date(Date.now() + 60_000),
          weekly: { windowStart, bar: 'general', amount: 20 },
        },
        {
          id: 'expired-hold',
          amount: 900,
          expiresAt: new Date(Date.now() - 60_000),
          weekly: { windowStart, bar: 'premium', amount: 40 },
        },
      ],
    });
    const read = () =>
      Balance.findOne({ user: target._id }).select('+weekly +reservations +reservedCredits').lean();
    const before = await read();

    const res = await request(app).get(`${BASE}/${target._id}`);

    expect(res.status).toBe(200);
    expect(res.body.bars.general).toMatchObject({ used: 40, reserved: 20, taken: 60 });
    expect(res.body.bars.premium).toMatchObject({ used: 10, reserved: 0, taken: 10 });
    expect(res.body.extra.available).toBe(900);
    expect(JSON.stringify(res.body)).not.toContain('hold');
    expect(await read()).toEqual(before);
  });

  it('404 for an unknown user and 400 for a malformed id', async () => {
    const missing = new mongoose.Types.ObjectId().toString();
    expect((await request(app).get(`${BASE}/${missing}`)).body.code).toBe('USER_NOT_FOUND');
    expect((await request(app).get(`${BASE}/nope`)).status).toBe(400);
  });
});
