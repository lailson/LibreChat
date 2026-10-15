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

const { sendEmail } = require('~/server/utils');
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

describe('revoking an invite', () => {
  const criaConvite = () =>
    Token.create({
      userId: new mongoose.Types.ObjectId(),
      email: 'pedro@example.com',
      token: 'hash-proprio',
      type: 'invite',
      tenantId: 'senai',
      createdAt: Date.now(),
      expiresAt: new Date(Date.now() + 604800 * 1000),
    });

  it("revokes the tenant's own invite: 200 and the token is gone", async () => {
    const invite = await criaConvite();

    const response = await request(app).delete(`/api/admin/invites/${invite._id}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true });
    expect(await Token.findById(invite._id)).toBeNull();
  });

  // lista encalhada na tela ou clique duplo: o 404 é a resposta clara do card
  // (#140), não um erro — e não pode derrubar o convite que sobrou
  it('answers a clear 404 when the invite no longer exists', async () => {
    const inexistente = new mongoose.Types.ObjectId();
    await criaConvite();

    const response = await request(app).delete(`/api/admin/invites/${inexistente}`);

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ message: 'Invite not found' });
    expect(await Token.countDocuments({ type: 'invite' })).toBe(1);
  });

  it('answers 400 to a malformed id, not the CastError 500 it used to become', async () => {
    const response = await request(app).delete('/api/admin/invites/nao-e-um-id');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ message: 'Invalid invite ID format' });
  });
});

describe('listing invites', () => {
  // o painel trata qualquer resposta fora do contrato como erro de upstream e
  // NUNCA como lista vazia (labschat-dashboard#21); engolir a falha num [] aqui
  // mostrava uma queda do mongo como "convites revogados"
  it('answers 500 on a query failure: an outage is never an empty list', async () => {
    jest.spyOn(Token, 'find').mockImplementationOnce(() => ({
      lean: () => Promise.reject(new Error('db down')),
    }));

    const response = await request(app).get('/api/admin/invites');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ message: 'Failed to list invites' });
  });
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

  describe('a new invite replaces the pending ones of the same address', () => {
    const tokens = async () =>
      (await Token.find({ type: 'invite' }).sort({ createdAt: 1 }).lean()).map((t) => t.token);

    /** Backdates the existing invites a second: two quick POSTs can share a millisecond. */
    const envelhece = () =>
      Token.updateMany({ type: 'invite' }, { $set: { createdAt: new Date(Date.now() - 1000) } });

    it('keeps only the newest invite once its email went out', async () => {
      await request(app).post('/api/admin/invites').send({ email: 'pedro@example.com' });
      await envelhece();
      const [first] = await tokens();

      const response = await request(app)
        .post('/api/admin/invites')
        .send({ email: ' Pedro@Example.com' });

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ emailSent: true, replaced: 1 });
      const left = await tokens();
      expect(left).toHaveLength(1);
      expect(left[0]).not.toBe(first);
    });

    it('keeps the old invite when the new email failed: it may be the only working link', async () => {
      await request(app).post('/api/admin/invites').send({ email: 'pedro@example.com' });
      await envelhece();
      sendEmail.mockRejectedValueOnce(new Error('smtp down'));

      const response = await request(app)
        .post('/api/admin/invites')
        .send({ email: 'pedro@example.com' });

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ emailSent: false, replaced: 0 });
      expect(await tokens()).toHaveLength(2);
    });

    it("never replaces another brand's invite to the same address", async () => {
      await Token.create({
        userId: new mongoose.Types.ObjectId(),
        email: 'pedro@example.com',
        token: 'hash-sesi',
        type: 'invite',
        tenantId: 'sesi',
        createdAt: Date.now(),
        expiresAt: new Date(Date.now() + 604800 * 1000),
      });

      const response = await request(app)
        .post('/api/admin/invites')
        .send({ email: 'pedro@example.com' });

      expect(response.body.replaced).toBe(0);
      expect(await Token.findOne({ token: 'hash-sesi' })).not.toBeNull();
    });
  });
});
