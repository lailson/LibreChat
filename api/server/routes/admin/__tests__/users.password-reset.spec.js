const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { logger, SystemCapabilities } = require('@librechat/data-schemas');
const { MongoMemoryServer } = require('mongodb-memory-server');

/**
 * Rota POST /api/admin/users/:id/password-reset (TASK-473) com banco real em
 * memória, como o users.spec.js vizinho. O e-mail é mockado nos dois estados
 * (configurado e não configurado); token, hash e escopo de tenant rodam de
 * verdade contra o Mongo.
 *
 * `emailConfigurado` alterna o checkEmailConfig por teste; `emails` acumula o
 * que foi "enviado" para o teste conferir destinatário e assunto.
 */
const auth = { id: '', role: 'ADMIN', tenantId: null };
const mockEmails = [];
let mockEmailConfigurado = false;

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) => {
    req.user = { id: auth.id, role: auth.role, tenantId: auth.tenantId };
    next();
  },
}));

jest.mock('~/server/services/Agents/triggers', () => ({
  drainAgentTriggerDeliveriesForUser: jest.fn().mockResolvedValue(undefined),
  prepareAgentTriggerUserPurge: jest.fn().mockResolvedValue(undefined),
  cancelAgentTriggerUserPurge: jest.fn().mockResolvedValue(undefined),
  purgeAgentTriggerDeliveriesForUser: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({}),
  invalidateCodeEnvironmentConfigCache: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@librechat/api', () => {
  const actual = jest.requireActual('@librechat/api');
  return {
    ...actual,
    checkEmailConfig: () => mockEmailConfigurado,
  };
});

jest.mock('~/server/utils', () => ({
  sendEmail: jest.fn(async (payload) => {
    mockEmails.push(payload);
  }),
}));

const dbModels = require('~/db/models');
const db = require('~/models');

logger.silent = true;

let mongoServer;
let app;
let User, SystemGrant, Token;

const criaUsuario = (over = {}) =>
  User.create({
    email: `u-${new mongoose.Types.ObjectId()}@teste.local`,
    name: 'Usuário',
    provider: 'local',
    role: 'USER',
    ...over,
  });

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  ({ User, SystemGrant, Token } = dbModels);

  app = express();
  app.use(express.json());
  app.use('/api/admin/users', require('../users'));
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  await Promise.all([User.deleteMany({}), SystemGrant.deleteMany({}), Token.deleteMany({})]);
  // espelho do seedSystemGrants de produção: TODAS as capabilities no ADMIN
  await SystemGrant.insertMany(
    Object.values(SystemCapabilities).map((capability) => ({
      principalType: 'role',
      principalId: 'ADMIN',
      capability,
      grantedAt: new Date(),
    })),
  );
  mockEmails.length = 0;
  mockEmailConfigurado = false;
  auth.role = 'ADMIN';
  auth.tenantId = null;
  auth.id = (await criaUsuario({ role: 'ADMIN' }))._id.toString();
});

describe('POST /api/admin/users/:id/password-reset', () => {
  it('emite link de 15 min quando a instância não tem e-mail configurado', async () => {
    const target = await criaUsuario();
    const res = await request(app).post(`/api/admin/users/${target._id}/password-reset`);
    expect(res.status).toBe(200);
    expect(res.body.emailSent).toBe(false);
    expect(res.body.link).toContain(`/reset-password?token=`);
    expect(res.body.link).toContain(`userId=${target._id}`);

    const tokens = await Token.find({ userId: target._id, type: 'password_reset' });
    expect(tokens).toHaveLength(1);
    expect(tokens[0].expiresAt.getTime()).toBeGreaterThan(Date.now());
    // 15 min a partir de agora (com folga de relógio de 2 s)
    expect(tokens[0].expiresAt.getTime()).toBeLessThan(Date.now() + 902_000);
  });

  it('envia o e-mail de redefinição quando o e-mail está configurado e não devolve o link', async () => {
    mockEmailConfigurado = true;
    const target = await criaUsuario();
    const res = await request(app).post(`/api/admin/users/${target._id}/password-reset`);
    expect(res.status).toBe(200);
    expect(res.body.emailSent).toBe(true);
    expect(res.body.link).toBeUndefined();
    expect(mockEmails).toHaveLength(1);
    expect(mockEmails[0].email).toBe(target.email);
    expect(mockEmails[0].subject).toBe('Redefinição de senha solicitada');
    expect(mockEmails[0].payload.link).toContain(`/reset-password?token=`);
  });

  it('derruba os tokens de reset anteriores: um link por vez', async () => {
    const target = await criaUsuario();
    await Token.collection.insertOne({
      userId: target._id,
      type: 'password_reset',
      token: 'hash-antigo',
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 900_000),
    });
    const res = await request(app).post(`/api/admin/users/${target._id}/password-reset`);
    expect(res.status).toBe(200);
    const tokens = await Token.find({ userId: target._id, type: 'password_reset' });
    expect(tokens).toHaveLength(1);
    expect(tokens[0].token).not.toBe('hash-antigo');
  });

  it('recusa o reset da própria conta (400)', async () => {
    const res = await request(app).post(`/api/admin/users/${auth.id}/password-reset`);
    expect(res.status).toBe(400);
  });

  it('usuário de outra marca (tenantId) não é alcançável: 404', async () => {
    const target = await criaUsuario({ tenantId: 'marca-x' });
    const res = await request(app).post(`/api/admin/users/${target._id}/password-reset`);
    expect(res.status).toBe(404);
  });

  it('usuário inexistente: 404', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    const res = await request(app).post(`/api/admin/users/${id}/password-reset`);
    expect(res.status).toBe(404);
  });

  it('sem a capability MANAGE_USERS: 403', async () => {
    await SystemGrant.deleteMany({});
    // só a capability de ler: o resto do guard nega
    await SystemGrant.insertMany([
      {
        principalType: 'role',
        principalId: 'ADMIN',
        capability: SystemCapabilities.ACCESS_ADMIN,
        grantedAt: new Date(),
      },
      {
        principalType: 'role',
        principalId: 'ADMIN',
        capability: SystemCapabilities.READ_USERS,
        grantedAt: new Date(),
      },
    ]);
    const target = await criaUsuario();
    const res = await request(app).post(`/api/admin/users/${target._id}/password-reset`);
    expect(res.status).toBe(403);
    expect(await Token.countDocuments({ userId: target._id })).toBe(0);
  });
});
