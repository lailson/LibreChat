const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { logger } = require('@librechat/data-schemas');
const { MongoMemoryServer } = require('mongodb-memory-server');

jest.mock('~/server/middleware', () => ({
  // Injeta o admin autenticado, como em produção: o escopo de tenant das
  // consultas sai de `req.user.tenantId`, e um mock sem user mascarava isso.
  requireJwtAuth: (req, res, next) => {
    req.user = { id: 'admin-1', role: 'ADMIN', tenantId: 'senai' };
    next();
  },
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
    await User.create({
      email: 'pedro@example.com',
      name: 'Pedro',
      provider: 'local',
      tenantId: 'senai',
    });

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

  // Um host multi-app serve varias marcas sobre UM mongo e um user pool
  // (docker-compose.yml.j2: "several branded apps over one backend"). Sem
  // escopo de tenant, o painel de uma marca listava e revogava o convite da
  // outra — e o campo carrega e-mail de terceiro.
  it('nao lista nem revoga convite de outra marca do mesmo host', async () => {
    const alheio = await Token.create({
      userId: new mongoose.Types.ObjectId(),
      email: 'contato@sesi.example.com',
      token: 'hash-alheio',
      type: 'invite',
      tenantId: 'sesi',
      createdAt: Date.now(),
      expiresAt: new Date(Date.now() + 604800 * 1000),
    });

    const lista = await request(app).get('/api/admin/invites');
    expect(lista.status).toBe(200);
    expect(lista.body.map((i) => i.email)).not.toContain('contato@sesi.example.com');

    const revoga = await request(app).delete(`/api/admin/invites/${alheio._id}`);
    expect(revoga.status).toBe(404);
    expect(await Token.findById(alheio._id)).not.toBeNull();
  });
});
