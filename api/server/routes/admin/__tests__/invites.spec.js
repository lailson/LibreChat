const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { logger } = require('@librechat/data-schemas');
const { MongoMemoryServer } = require('mongodb-memory-server');

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) => next(),
  checkAdmin: (req, res, next) => next(),
}));

jest.mock('~/server/utils', () => ({
  ...jest.requireActual('~/server/utils'),
  sendEmail: jest.fn().mockResolvedValue(undefined),
}));

const dbModels = require('~/db/models');

logger.silent = true;

let mongoServer;
let app;
let Token, User;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());

  ({ Token, User } = dbModels);

  app = express();
  app.use(express.json());
  app.use('/api/admin/invites', require('../invites'));
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  await Token.deleteMany({});
  await User.deleteMany({});
});

describe('POST /api/admin/invites', () => {
  it('stores, echoes and dates the invite under the lowercased address', async () => {
    const response = await request(app)
      .post('/api/admin/invites')
      .send({ email: '  Pedro@Example.com ' });

    expect(response.status).toBe(200);
    expect(response.body.email).toBe('pedro@example.com');
    expect(response.body.expiresAt).toBeDefined();

    const stored = await Token.findOne({ type: 'invite' }).lean();
    expect(stored.email).toBe('pedro@example.com');
  });

  it('recognizes an existing user whose address was typed with different casing', async () => {
    await User.create({ email: 'pedro@example.com', name: 'Pedro', provider: 'local' });

    const response = await request(app)
      .post('/api/admin/invites')
      .send({ email: 'Pedro@Example.com' });

    expect(response.status).toBe(409);
    expect(await Token.countDocuments({ type: 'invite' })).toBe(0);
  });

  it('rejects an address without an at sign', async () => {
    const response = await request(app).post('/api/admin/invites').send({ email: 'pedro' });

    expect(response.status).toBe(400);
  });
});
