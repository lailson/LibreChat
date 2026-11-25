const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { weekWindow } = require('librechat-data-provider');
const { createModels } = require('@librechat/data-schemas');

/**
 * GET /api/balance through the real route, middleware and database methods. Only the JWT check
 * and the app config lookup are replaced, so the response is the exact public projection.
 */

let mockAppConfig;

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (_req, _res, next) => next(),
}));

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn(async () => mockAppConfig),
}));

const weekly = {
  enabled: true,
  general: 1000,
  premium: 400,
  reset: { weekday: 6, hour: 0, tz: 'America/Fortaleza' },
};

let mongoServer;
let userId;
let balanceRouter;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  createModels(mongoose);
  balanceRouter = require('../balance');
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(() => {
  userId = new mongoose.Types.ObjectId();
});

afterEach(async () => {
  await mongoose.models.Balance.deleteMany({});
});

function createApp() {
  const app = express();
  app.use((req, _res, next) => {
    req.user = { _id: userId, id: userId.toString(), role: 'USER' };
    next();
  });
  app.use('/api/balance', balanceRouter);
  return app;
}

async function seedWeekly(used, reservations = []) {
  const { windowStart } = weekWindow(new Date(), 'America/Fortaleza', 6, 0);
  await mongoose.models.Balance.collection.insertOne({
    user: userId,
    tokenCredits: 500,
    autoRefillEnabled: false,
    weeklyLimit: { general: 1000, premium: 400 },
    weekly: { windowStart, used, reserved: { general: 0, premium: 0 }, resets: [] },
    reservations,
    reservedCredits: reservations.reduce((sum, held) => sum + held.amount, 0),
  });
  return windowStart;
}

describe('GET /api/balance', () => {
  test('weekly tenants receive percentages, the reset instant and extra credits only', async () => {
    mockAppConfig = { balance: { enabled: true, startBalance: 0, weekly } };
    await seedWeekly({ general: 850, premium: 380 }, [
      { id: 'held', amount: 120, expiresAt: new Date(Date.now() + 60_000) },
    ]);

    const res = await request(createApp()).get('/api/balance');

    expect(res.status).toBe(200);
    expect(res.body.weekly).toEqual({
      resetsAt: weekWindow(new Date(), 'America/Fortaleza', 6, 0).resetsAt.toISOString(),
      timezone: 'America/Fortaleza',
      general: { pct: 85, unavailable: false },
      premium: { pct: 95, unavailable: false },
      extra: 380,
    });
    const text = JSON.stringify(res.body);
    for (const field of ['weeklyLimit', 'used', 'limit', 'reservations', 'reservedCredits']) {
      expect(text).not.toContain(`"${field}"`);
    }
    expect(res.body).not.toHaveProperty('user');
    expect(res.body).not.toHaveProperty('_id');
  });

  test('a configured zero limit is reported as unavailable', async () => {
    mockAppConfig = {
      balance: { enabled: true, startBalance: 0, weekly: { ...weekly, premium: 0 } },
    };
    await seedWeekly({ general: 0, premium: 0 });

    const res = await request(createApp()).get('/api/balance');

    expect(res.body.weekly.premium).toEqual({ pct: 0, unavailable: true });
  });

  test('tenants without weekly keep the legacy response and hide stored weekly data', async () => {
    mockAppConfig = { balance: { enabled: true, startBalance: 0 } };
    await seedWeekly({ general: 850, premium: 380 });

    const res = await request(createApp()).get('/api/balance');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ tokenCredits: 500, autoRefillEnabled: false });
  });

  test('balance disabled answers 204', async () => {
    mockAppConfig = { balance: { enabled: false } };

    const res = await request(createApp()).get('/api/balance');

    expect(res.status).toBe(204);
  });
});
