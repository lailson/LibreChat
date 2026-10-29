const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { logger, SystemCapabilities } = require('@librechat/data-schemas');
const { MongoMemoryServer } = require('mongodb-memory-server');

/**
 * Rota DELETE /api/admin/users/:id (A2/TASK-11) com BANCO REAL em memória —
 * a política do repo (AGENTS.md: "real logic over mocks") e o vizinho
 * invites.spec.js. O único mock de DB-adjacente é o módulo de triggers
 * (orquestração assíncrona de entregas, coberto pelos testes dele); models,
 * capabilities e cascata rodam de verdade.
 *
 * O usuário autenticado é mutável por teste (`auth`) — o papel define as
 * capabilities resolvidas pelos grants semeados como o seedSystemGrants de
 * produção faz.
 */
const auth = { id: '', role: 'ADMIN' };

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) => {
    req.user = { id: auth.id, role: auth.role };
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

const dbModels = require('~/db/models');
const db = require('~/models');

logger.silent = true;

let mongoServer;
let app;
let User, SharedLink, AclEntry, SystemGrant;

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
  ({ User, SharedLink, AclEntry, SystemGrant } = dbModels);

  app = express();
  app.use(express.json());
  app.use('/api/admin/users', require('../users'));
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    SharedLink.deleteMany({}),
    AclEntry.deleteMany({}),
    SystemGrant.deleteMany({}),
  ]);
  // espelho do seedSystemGrants de produção: TODAS as capabilities no ADMIN
  await SystemGrant.insertMany(
    Object.values(SystemCapabilities).map((capability) => ({
      principalType: 'role',
      principalId: 'ADMIN',
      capability,
      grantedAt: new Date(),
    })),
  );
  auth.role = 'ADMIN';
  auth.id = (await criaUsuario({ role: 'ADMIN' }))._id.toString();
});

describe('DELETE /api/admin/users/:id', () => {
  it('deletes dependent account data, keeps the ledger, and reads no balance afterwards', async () => {
    const target = await criaUsuario();
    const other = await criaUsuario();
    const userId = target._id.toString();
    const conversationId = `owned-${userId}`;
    await dbModels.Balance.create({ user: target._id, tokenCredits: 1200000 });
    await dbModels.Balance.create({ user: other._id, tokenCredits: 900000 });
    await dbModels.Conversation.create({ conversationId, user: userId, endpoint: 'openAI' });
    await dbModels.Message.collection.insertMany([
      { messageId: `owned-${userId}`, conversationId, user: userId },
      { messageId: `legacy-${userId}`, conversationId, user: null },
      {
        messageId: `foreign-${userId}`,
        conversationId,
        user: other._id.toString(),
        tenantId: 'another-tenant',
      },
      {
        messageId: `other-${userId}`,
        conversationId: `other-${userId}`,
        user: other._id.toString(),
      },
    ]);
    const ledger = await dbModels.Transaction.collection.insertOne({
      user: target._id,
      tokenValue: -500,
      context: 'message',
    });
    for (const [model, ownerField] of [
      [dbModels.Session, 'user'],
      [dbModels.Token, 'userId'],
      [dbModels.Key, 'userId'],
      [dbModels.AgentApiKey, 'userId'],
      [dbModels.RefreshTokenBridge, 'userId'],
    ]) {
      await model.collection.insertOne({
        [ownerField]: model.modelName === 'RefreshTokenBridge' ? userId : target._id,
      });
    }

    expect((await db.findBalanceByUser(userId)).tokenCredits).toBe(1200000);
    const response = await request(app).delete(`/api/admin/users/${userId}`);
    expect(response.status).toBe(200);
    expect(await User.findById(target._id)).toBeNull();
    expect(await db.findBalanceByUser(userId)).toBeNull();
    expect((await db.findBalanceByUser(other._id.toString())).tokenCredits).toBe(900000);
    expect(await dbModels.Conversation.findOne({ conversationId })).toBeNull();
    expect(await dbModels.Message.find({ conversationId, tenantId: null })).toHaveLength(0);
    expect(await dbModels.Message.findOne({ messageId: `foreign-${userId}` })).not.toBeNull();
    expect(await dbModels.Message.findOne({ messageId: `other-${userId}` })).not.toBeNull();
    for (const [model, ownerField] of [
      [dbModels.Session, 'user'],
      [dbModels.Token, 'userId'],
      [dbModels.Key, 'userId'],
      [dbModels.AgentApiKey, 'userId'],
      [dbModels.RefreshTokenBridge, 'userId'],
    ]) {
      expect(await model.countDocuments({ [ownerField]: userId })).toBe(0);
    }
    expect(await dbModels.Transaction.collection.findOne({ _id: ledger.insertedId })).toMatchObject(
      { user: target._id, tokenValue: -500 },
    );
  });

  it.each([
    ['credentials', 'Session', 'deleteMany'],
    ['messages', 'Message', 'deleteMany'],
    ['conversations', 'Conversation', 'deleteMany'],
    ['balance', 'Balance', 'deleteMany'],
    ['user', 'User', 'deleteOne'],
  ])('keeps a failed %s stage fenced and resumes deletion', async (stage, model, operation) => {
    const password = 'ValidPassword123!';
    const target = await criaUsuario({
      password: await bcrypt.hash(password, 4),
      emailVerified: true,
    });
    const userId = target._id.toString();
    const local = require('~/strategies/localStrategy')();
    const authenticate = () =>
      new Promise((resolve, reject) => {
        local._verify(
          { body: { email: target.email, password }, ip: '127.0.0.1' },
          target.email,
          password,
          (error, user) => {
            if (error) reject(error);
            else resolve(user);
          },
        );
      });
    expect(await authenticate()).toMatchObject({ email: target.email });
    await dbModels.Balance.create({ user: target._id, tokenCredits: 1200000 });
    const failure = jest
      .spyOn(dbModels[model].collection, operation)
      .mockRejectedValueOnce(new Error('Mongo write unavailable'));
    const failed = await request(app).delete(`/api/admin/users/${userId}`);
    failure.mockRestore();
    expect(failed.status).toBe(500);
    const fenced = await User.findById(target._id).select(
      '+agentTriggerDeletionStartedAt +accountDeletionRetryable',
    );
    expect(fenced).toMatchObject({ accountDeletionRetryable: true });
    expect(fenced.agentTriggerDeletionStartedAt).toBeInstanceOf(Date);
    expect(await db.isAgentTriggerPrincipalActive(userId)).toBe(false);
    expect(
      await db.cancelAgentTriggerUserDeletion(userId, fenced.agentTriggerDeletionStartedAt),
    ).toBe(false);
    if (stage === 'user') {
      expect(await db.findBalanceByUser(userId)).toBeNull();
    } else {
      expect((await db.findBalanceByUser(userId)).tokenCredits).toBe(1200000);
    }
    process.env.JWT_SECRET ??= 'local-cascade-test-secret';
    const strategy = require('~/strategies/jwtStrategy')();
    const authentication = await new Promise((resolve, reject) => {
      strategy._verify({ headers: {} }, { id: userId }, (error, user, info) => {
        if (error) reject(error);
        else resolve({ user, info });
      });
    });
    expect(authentication).toMatchObject({
      user: false,
      info: { code: 'ACCOUNT_DELETION_IN_PROGRESS' },
    });
    expect(await authenticate()).toBe(false);
    const credentials = jest.spyOn(dbModels.Session.collection, 'deleteMany');
    const retry = await request(app).delete(`/api/admin/users/${userId}`);
    expect(retry.status).toBe(200);
    expect(credentials).toHaveBeenCalled();
    credentials.mockRestore();
    expect(await User.findById(target._id)).toBeNull();
    expect(await db.findBalanceByUser(userId)).toBeNull();
  });

  it('exclui a conta e a cascata disponível: links compartilhados e ACLs do usuário', async () => {
    const alvo = await criaUsuario({ email: 'alvo@teste.local' });
    await SharedLink.create({
      user: alvo._id.toString(),
      shareId: 'share-1',
      conversationId: 'convo-1',
      title: 'Conversa',
    });
    await AclEntry.create({
      principalType: 'user',
      principalId: alvo._id,
      principalModel: 'User',
      resourceType: 'sharedLink',
      resourceId: new mongoose.Types.ObjectId(),
      permBits: 1,
    });

    const response = await request(app).delete(`/api/admin/users/${alvo._id}`);

    expect(response.status).toBe(200);
    expect(await User.countDocuments({ _id: alvo._id })).toBe(0);
    // sem isto o link público seguiria servindo o conteúdo do excluído
    expect(await SharedLink.countDocuments({ user: alvo._id.toString() })).toBe(0);
    expect(await AclEntry.countDocuments({ principalId: alvo._id })).toBe(0);
  });

  it('sem a capability MANAGE_USERS devolve 403 e não toca no usuário', async () => {
    const alvo = await criaUsuario({ email: 'intocavel@teste.local' });
    auth.role = 'USER'; // papel sem grants semeados

    const response = await request(app).delete(`/api/admin/users/${alvo._id}`);

    expect(response.status).toBe(403);
    expect(await User.countDocuments({ _id: alvo._id })).toBe(1);
  });

  it('GET lista com READ_USERS (contraste do portão de capability)', async () => {
    const response = await request(app).get('/api/admin/users');
    expect(response.status).toBe(200);
    expect(Array.isArray(response.body.users)).toBe(true);
    expect(response.body.users.some((u) => u.id === auth.id)).toBe(true);
  });

  it('recusa a auto-exclusão também com ObjectId em CAIXA ALTA (regressão)', async () => {
    const eu = auth.id;

    const exato = await request(app).delete(`/api/admin/users/${eu}`);
    expect(exato.status).toBe(403);

    const maiusculo = await request(app).delete(`/api/admin/users/${eu.toUpperCase()}`);
    expect(maiusculo.status).toBe(403);

    expect(await User.countDocuments({ _id: eu })).toBe(1);
  });

  it('recusa excluir o último ADMIN do tenant', async () => {
    const unicoAdmin = await criaUsuario({ role: 'ADMIN', email: 'unico-admin@teste.local' });
    // caller NÃO é admin (senão contaria 2 no guard do último admin), mas
    // recebe as capabilities por grants do papel USER
    auth.id = (
      await criaUsuario({ role: 'USER', email: 'caller-user@teste.local' })
    )._id.toString();
    auth.role = 'USER';
    // o ADMIN semeado no beforeEach não existe neste cenário: o único admin
    // do tenant é o alvo
    await User.deleteMany({ role: 'ADMIN', _id: { $ne: unicoAdmin._id } });
    await SystemGrant.insertMany(
      [
        SystemCapabilities.ACCESS_ADMIN,
        SystemCapabilities.READ_USERS,
        SystemCapabilities.MANAGE_USERS,
      ].map((capability) => ({
        principalType: 'role',
        principalId: 'USER',
        capability,
        grantedAt: new Date(),
      })),
    );

    const response = await request(app).delete(`/api/admin/users/${unicoAdmin._id}`);

    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/last admin/i);
    expect(await User.countDocuments({ _id: unicoAdmin._id })).toBe(1);
  });

  it('404 para usuário inexistente e 400 para id fora do formato', async () => {
    const inexistente = await request(app).delete(
      `/api/admin/users/${new mongoose.Types.ObjectId()}`,
    );
    expect(inexistente.status).toBe(404);

    const invalido = await request(app).delete('/api/admin/users/nao-e-objectid');
    expect(invalido.status).toBe(400);
  });

  it('409 quando já existe exclusão em andamento para o usuário (fence real)', async () => {
    const alvo = await criaUsuario({ email: 'em-curso@teste.local' });
    await db.beginAgentTriggerUserDeletion(alvo._id.toString(), new Date());

    const response = await request(app).delete(`/api/admin/users/${alvo._id}`);

    expect(response.status).toBe(409);
    expect(await User.countDocuments({ _id: alvo._id })).toBe(1);
  });
});
