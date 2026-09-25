const express = require('express');
const request = require('supertest');
const { SystemCapabilities, logger } = require('@librechat/data-schemas');

jest.mock('~/server/middleware', () => ({
  // Injeta o admin autenticado, como em produção (mesmo padrão do invites.spec).
  requireJwtAuth: (req, res, next) => {
    req.user = { id: 'admin-1', role: 'ADMIN' };
    next();
  },
}));

jest.mock('~/models', () => ({
  getUserPrincipals: jest.fn(),
  hasCapabilityForPrincipals: jest.fn(),
  findUsers: jest.fn(),
  countUsers: jest.fn(),
  deleteUserById: jest.fn(),
  deleteUserCodeEnvironments: jest.fn(),
  deleteConfig: jest.fn(),
  deleteAclEntries: jest.fn(),
  beginAgentTriggerUserDeletion: jest.fn(),
  cancelAgentTriggerUserDeletion: jest.fn(),
}));

jest.mock('~/server/services/Agents/triggers', () => ({
  drainAgentTriggerDeliveriesForUser: jest.fn(),
  prepareAgentTriggerUserPurge: jest.fn(),
  cancelAgentTriggerUserPurge: jest.fn(),
  purgeAgentTriggerDeliveriesForUser: jest.fn(),
}));

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({}),
  invalidateCodeEnvironmentConfigCache: jest.fn().mockResolvedValue(undefined),
}));

const db = require('~/models');
const triggers = require('~/server/services/Agents/triggers');
const router = require('../users');

logger.silent = true;

const TODAS_AS_CAPACITIES = Object.values(SystemCapabilities);
let capsHeld;

const app = express();
app.use(express.json());
app.use('/api/admin/users', router);

beforeEach(() => {
  capsHeld = new Set(TODAS_AS_CAPACITIES);
  db.getUserPrincipals.mockResolvedValue(['role:ADMIN']);
  db.hasCapabilityForPrincipals.mockImplementation(({ capability }) =>
    Promise.resolve(capsHeld.has(capability)),
  );
  db.findUsers.mockResolvedValue([{ role: 'USER' }]);
  db.countUsers.mockResolvedValue(5);
  db.deleteUserById.mockResolvedValue({
    deletedCount: 1,
    message: 'User was deleted successfully.',
  });
  db.beginAgentTriggerUserDeletion.mockResolvedValue('started');
  db.cancelAgentTriggerUserDeletion.mockResolvedValue(undefined);
  db.deleteConfig.mockResolvedValue({});
  db.deleteAclEntries.mockResolvedValue({});
  triggers.prepareAgentTriggerUserPurge.mockResolvedValue(undefined);
  triggers.drainAgentTriggerDeliveriesForUser.mockResolvedValue(undefined);
  triggers.purgeAgentTriggerDeliveriesForUser.mockResolvedValue(undefined);
  triggers.cancelAgentTriggerUserPurge.mockResolvedValue(undefined);
});

describe('Autorização por capability (A2/TASK-11)', () => {
  it('DELETE exige a capability MANAGE_USERS', async () => {
    capsHeld.delete(SystemCapabilities.MANAGE_USERS);

    const response = await request(app).delete('/api/admin/users/6a7f3a53318f8ad1a9d86655');

    expect(response.status).toBe(403);
    expect(db.deleteUserById).not.toHaveBeenCalled();
  });

  it('GET lista usuários com READ_USERS', async () => {
    const response = await request(app).get('/api/admin/users');

    expect(response.status).toBe(200);
    expect(response.body.users).toBeDefined();
  });

  it('GET recusa quem não tem READ_USERS', async () => {
    capsHeld.delete(SystemCapabilities.READ_USERS);

    const response = await request(app).get('/api/admin/users');

    expect(response.status).toBe(403);
  });
});

describe('DELETE /api/admin/users/:id', () => {
  const alvo = '6a7f3a53318f8ad1a9d86655';

  it('exclui usuário e roda a cascata de limpeza', async () => {
    const response = await request(app).delete(`/api/admin/users/${alvo}`);

    expect(response.status).toBe(200);
    expect(db.deleteUserById).toHaveBeenCalledWith(alvo);
    expect(db.deleteConfig).toHaveBeenCalled();
    expect(db.deleteAclEntries).toHaveBeenCalled();
  });

  it('recusa excluir a própria conta', async () => {
    const response = await request(app).delete('/api/admin/users/admin-1');

    expect(response.status).toBe(400);
    expect(db.deleteUserById).not.toHaveBeenCalled();
  });

  it('recusa excluir o último admin', async () => {
    db.findUsers.mockResolvedValue([{ role: 'ADMIN' }]);
    db.countUsers.mockResolvedValue(1);

    const response = await request(app).delete(`/api/admin/users/${alvo}`);

    expect(response.status).toBe(400);
    expect(db.deleteUserById).not.toHaveBeenCalled();
  });

  it('devolve 404 e desfaz o fence quando o usuário não existe', async () => {
    db.deleteUserById.mockResolvedValue({ deletedCount: 0 });

    const response = await request(app).delete(`/api/admin/users/${alvo}`);

    expect(response.status).toBe(404);
    expect(triggers.cancelAgentTriggerUserPurge).toHaveBeenCalled();
    expect(db.cancelAgentTriggerUserDeletion).toHaveBeenCalled();
  });

  it('devolve 409 quando já há exclusão em progresso para o usuário', async () => {
    db.beginAgentTriggerUserDeletion.mockResolvedValue('in_progress');

    const response = await request(app).delete(`/api/admin/users/${alvo}`);

    expect(response.status).toBe(409);
    expect(db.deleteUserById).not.toHaveBeenCalled();
  });

  it('recusa id inválido antes de tocar o banco', async () => {
    const response = await request(app).delete('/api/admin/users/nao-e-um-objectid');

    expect(response.status).toBe(400);
    expect(db.beginAgentTriggerUserDeletion).not.toHaveBeenCalled();
  });
});
