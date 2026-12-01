const express = require('express');
const request = require('supertest');

/** Every role check a request passed through, as its permission set ("USE+UPDATE"). */
const mockAccessChecks = [];

jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  Tokenizer: {
    getTokenCount: jest.fn().mockReturnValue(5),
  },
  generateCheckAccess: jest.fn(({ permissions }) => (req, res, next) => {
    mockAccessChecks.push(permissions.join('+'));
    next();
  }),
}));

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
}));

jest.mock('~/models', () => ({
  getAllUserMemories: jest.fn(),
  getUserMemories: jest.fn(),
  toggleUserMemories: jest.fn(),
  getRoleByName: jest.fn(),
  createMemory: jest.fn(),
  deleteMemory: jest.fn(),
  setMemory: jest.fn(),
  setMemoryById: jest.fn(),
  deleteMemoryById: jest.fn(),
  getAgents: jest.fn(),
}));

jest.mock('~/server/services/PermissionService', () => ({
  findAccessibleResources: jest.fn().mockResolvedValue([]),
}));

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) => next(),
  configMiddleware: (req, res, next) => next(),
}));

const {
  createMemory,
  setMemory,
  setMemoryById,
  getUserMemories,
  toggleUserMemories,
} = require('~/models');

describe('memories routes', () => {
  let app;

  beforeAll(() => {
    const memoriesRouter = require('../memories');

    app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      req.user = { id: 'user-1', role: 'USER' };
      next();
    });
    app.use('/api/memories', memoriesRouter);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockAccessChecks.length = 0;
  });

  describe('POST /', () => {
    it('returns 400 when the key contains invalid characters', async () => {
      const response = await request(app)
        .post('/api/memories')
        .send({ key: 'My Key!', value: 'some value' });

      expect(response.status).toBe(400);
      expect(response.body.error).toContain('lowercase letters and underscores');
      expect(createMemory).not.toHaveBeenCalled();
    });

    it('returns 400 when the key contains uppercase letters', async () => {
      const response = await request(app)
        .post('/api/memories')
        .send({ key: 'myKey', value: 'some value' });

      expect(response.status).toBe(400);
      expect(response.body.error).toContain('lowercase letters and underscores');
      expect(createMemory).not.toHaveBeenCalled();
    });

    it('creates a memory when the key is valid', async () => {
      getUserMemories
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ key: 'my_key', value: 'some value', tokenCount: 5 }]);
      createMemory.mockResolvedValue({ ok: true });

      const response = await request(app)
        .post('/api/memories')
        .send({ key: 'my_key', value: 'some value' });

      expect(response.status).toBe(201);
      expect(response.body.created).toBe(true);
      expect(createMemory).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-1', key: 'my_key' }),
      );
    });
    it.each([
      ['a Luhn-valid card', 'meu cartão é 4111 1111 1111 1111', 'card'],
      ['a valid CPF', 'meu CPF é 529.982.247-25', 'cpf'],
      ['an explicit password', 'senha: x', 'password'],
    ])('refuses to create a memory with %s', async (_label, value, category) => {
      getUserMemories.mockResolvedValue([]);

      const response = await request(app).post('/api/memories').send({ key: 'my_key', value });

      expect(response.status).toBe(400);
      expect(response.body).toEqual(
        expect.objectContaining({ error: 'memory_sensitive_data', category }),
      );
      expect(JSON.stringify(response.body)).not.toContain(value);
      expect(createMemory).not.toHaveBeenCalled();
    });

    it('creates a memory with a 16-digit number that fails the Luhn check', async () => {
      getUserMemories.mockResolvedValue([]);
      createMemory.mockResolvedValue({ ok: true });

      const response = await request(app)
        .post('/api/memories')
        .send({ key: 'my_key', value: 'Protocolo 4111 1111 1111 1112 e CPF 529.982.247-26' });

      expect(response.status).toBe(201);
      expect(createMemory).toHaveBeenCalledTimes(1);
    });
  });

  describe('PATCH /:key', () => {
    it('returns 400 when renaming to a key with invalid characters', async () => {
      const response = await request(app)
        .patch('/api/memories/my_key')
        .send({ key: 'New Key', value: 'updated value' });

      expect(response.status).toBe(400);
      expect(response.body.error).toContain('lowercase letters and underscores');
      expect(createMemory).not.toHaveBeenCalled();
    });

    it('returns 400 when the key is not a string', async () => {
      const response = await request(app)
        .patch('/api/memories/my_key')
        .send({ key: 123, value: 'updated value' });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('Key must be a string.');
      expect(setMemory).not.toHaveBeenCalled();
      expect(createMemory).not.toHaveBeenCalled();
    });

    it('rejects a whitespace-only rename instead of updating the existing memory', async () => {
      getUserMemories.mockResolvedValue([{ key: 'my_key', value: 'old value', tokenCount: 5 }]);
      setMemory.mockResolvedValue({ ok: true });

      const response = await request(app)
        .patch('/api/memories/my_key')
        .send({ key: ' \t\n ', value: 'updated value' });

      expect(response.status).toBe(400);
      expect(setMemory).not.toHaveBeenCalled();
      expect(createMemory).not.toHaveBeenCalled();
    });

    it('trims the new key before validating and renaming', async () => {
      const { deleteMemory } = require('~/models');
      getUserMemories
        .mockResolvedValueOnce([{ key: 'my_key', value: 'old value', tokenCount: 5 }])
        .mockResolvedValueOnce([{ key: 'new_key', value: 'updated value', tokenCount: 5 }]);
      createMemory.mockResolvedValue({ ok: true });
      deleteMemory.mockResolvedValue({ ok: true });

      const response = await request(app)
        .patch('/api/memories/my_key')
        .send({ key: '  new_key  ', value: 'updated value' });

      expect(response.status).toBe(200);
      expect(createMemory).toHaveBeenCalledWith(expect.objectContaining({ key: 'new_key' }));
      expect(deleteMemory).toHaveBeenCalledWith(expect.objectContaining({ key: 'my_key' }));
    });

    it('updates the value when the key is unchanged', async () => {
      getUserMemories
        .mockResolvedValueOnce([{ key: 'my_key', value: 'old value', tokenCount: 5 }])
        .mockResolvedValueOnce([{ key: 'my_key', value: 'updated value', tokenCount: 5 }]);
      setMemory.mockResolvedValue({ ok: true });

      const response = await request(app)
        .patch('/api/memories/my_key')
        .send({ value: 'updated value' });

      expect(response.status).toBe(200);
      expect(response.body.updated).toBe(true);
      expect(setMemory).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-1', key: 'my_key' }),
      );
    });

    it.each([
      ['a Luhn-valid card', { value: 'cartão 4111111111111111' }, 'card'],
      ['a valid CPF', { value: 'CPF 52998224725' }, 'cpf'],
      ['an explicit password', { value: 'minha senha é hunter2' }, 'password'],
      ['a password label in the renamed key', { key: 'senha_banco', value: 'abc123' }, 'password'],
    ])('refuses to update a memory with %s', async (_label, body, category) => {
      getUserMemories.mockResolvedValue([{ key: 'my_key', value: 'old value', tokenCount: 5 }]);

      const response = await request(app).patch('/api/memories/my_key').send(body);

      expect(response.status).toBe(400);
      expect(response.body).toEqual(
        expect.objectContaining({ error: 'memory_sensitive_data', category }),
      );
      expect(JSON.stringify(response.body)).not.toContain(body.value);
      expect(setMemory).not.toHaveBeenCalled();
      expect(createMemory).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /preferences', () => {
    it('updates the memory whose key is "preferences" when the body carries a value', async () => {
      getUserMemories
        .mockResolvedValueOnce([{ key: 'preferences', value: 'old value', tokenCount: 5 }])
        .mockResolvedValueOnce([{ key: 'preferences', value: 'updated value', tokenCount: 5 }]);
      setMemory.mockResolvedValue({ ok: true });

      const response = await request(app)
        .patch('/api/memories/preferences')
        .send({ key: 'preferences', value: 'updated value' });

      expect(response.status).toBe(200);
      expect(response.body.updated).toBe(true);
      expect(setMemory).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-1', key: 'preferences', value: 'updated value' }),
      );
      expect(toggleUserMemories).not.toHaveBeenCalled();
      expect(mockAccessChecks).toEqual(['USE+UPDATE']);
    });

    it('still toggles memory usage when the body carries a boolean "memories"', async () => {
      toggleUserMemories.mockResolvedValue({ personalization: { memories: false } });

      const response = await request(app)
        .patch('/api/memories/preferences')
        .send({ memories: false });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ updated: true, preferences: { memories: false } });
      expect(toggleUserMemories).toHaveBeenCalledWith('user-1', false);
      expect(setMemory).not.toHaveBeenCalled();
      expect(mockAccessChecks).toEqual(['USE+OPT_OUT']);
    });

    it('treats a body with both "memories" and "value" as the toggle', async () => {
      toggleUserMemories.mockResolvedValue({ personalization: { memories: true } });

      const response = await request(app)
        .patch('/api/memories/preferences')
        .send({ memories: true, value: 'x' });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ updated: true, preferences: { memories: true } });
      expect(toggleUserMemories).toHaveBeenCalledWith('user-1', true);
      expect(setMemory).not.toHaveBeenCalled();
      expect(mockAccessChecks).toEqual(['USE+OPT_OUT']);
    });

    it('keeps rejecting a toggle body without a boolean "memories"', async () => {
      const response = await request(app)
        .patch('/api/memories/preferences')
        .send({ memories: 'no' });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('memories must be a boolean value.');
      expect(toggleUserMemories).not.toHaveBeenCalled();
      expect(setMemory).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /id/:id', () => {
    const id = '507f1f77bcf86cd799439011';

    it.each([
      ['a Luhn-valid card', { value: 'cartão 4111 1111 1111 1111' }, 'card'],
      ['a valid CPF', { value: 'CPF 529.982.247-25' }, 'cpf'],
      ['an explicit password', { value: 'senha: hunter2' }, 'password'],
    ])('refuses to update by id with %s', async (_label, body, category) => {
      const response = await request(app).patch(`/api/memories/id/${id}`).send(body);

      expect(response.status).toBe(400);
      expect(response.body).toEqual(
        expect.objectContaining({ error: 'memory_sensitive_data', category }),
      );
      expect(JSON.stringify(response.body)).not.toContain(body.value);
      expect(setMemoryById).not.toHaveBeenCalled();
    });

    it('refuses a value-only update when the stored key names a password', async () => {
      setMemoryById.mockImplementation(async (params) =>
        params.acceptExistingKey?.('senha_banco') === false
          ? { ok: false, rejected: true }
          : { ok: true },
      );

      const response = await request(app)
        .patch(`/api/memories/id/${id}`)
        .send({ value: 'hunter2' });

      expect(response.status).toBe(400);
      expect(response.body).toEqual(
        expect.objectContaining({ error: 'memory_sensitive_data', category: 'password' }),
      );
      expect(JSON.stringify(response.body)).not.toContain('hunter2');
    });
  });
});
