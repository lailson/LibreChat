const mongoose = require('mongoose');
const express = require('express');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { AgentPreconditionError } = require('@librechat/data-schemas');
const {
  ResourceType,
  PrincipalType,
  PrincipalModel,
  PermissionBits,
} = require('librechat-data-provider');
const { canAccessAgentResource } = require('./canAccessAgentResource');
const { User, Role, AclEntry } = require('~/db/models');
const { createAgent, updateAgent, getAgent } = require('~/models');

/**
 * Authorization comes before the precondition: `PATCH /api/agents/:id` runs
 * `canAccessAgentResource({ EDIT })` before the update handler, so a caller without EDIT gets
 * the same 403 whether its `expected` matches or not (no way to probe another user's agent
 * through 409 vs 403), and nothing is written.
 */
describe('agent update precondition behind the EDIT check', () => {
  let mongoServer;
  let app;
  let owner;
  let agent;
  let actor;
  const handlerCalls = [];

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  async function grant(user, permBits) {
    await AclEntry.create({
      principalType: PrincipalType.USER,
      principalId: user._id,
      principalModel: PrincipalModel.USER,
      resourceType: ResourceType.AGENT,
      resourceId: agent._id,
      permBits,
      grantedBy: owner._id,
    });
  }

  function expectedFrom(stored) {
    return {
      updatedAt: new Date(stored.updatedAt).toISOString(),
      version: stored.versions.length,
      model: stored.model,
    };
  }

  beforeEach(async () => {
    await mongoose.connection.dropDatabase();
    handlerCalls.length = 0;
    await Role.create({ name: 'test-role', permissions: { AGENTS: { USE: true, CREATE: true } } });
    owner = await User.create({ email: 'o@example.test', username: 'o', role: 'test-role' });
    actor = await User.create({ email: 'a@example.test', username: 'a', role: 'test-role' });
    agent = await createAgent({
      id: `agent_${Date.now()}`,
      name: 'Synthetic',
      provider: 'openAI',
      model: 'gpt-5.4-mini',
      author: owner._id,
    });
    await grant(owner, PermissionBits.VIEW | PermissionBits.EDIT | PermissionBits.DELETE);

    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { id: actor._id.toString(), role: actor.role };
      next();
    });
    /** The route's ACL step, then a handler with the update handler's contract. */
    app.patch(
      '/api/agents/:id',
      canAccessAgentResource({ requiredPermission: PermissionBits.EDIT, resourceIdParam: 'id' }),
      async (req, res) => {
        handlerCalls.push(req.params.id);
        const { expected, ...update } = req.body;
        try {
          await updateAgent({ id: req.params.id }, update, {
            updatingUserId: req.user.id,
            expected,
          });
          return res.status(200).json({ ok: true });
        } catch (error) {
          if (error instanceof AgentPreconditionError) {
            return res.status(409).json({ error: error.message, details: error.details });
          }
          throw error;
        }
      },
    );
  });

  async function patch(expected) {
    return request(app).patch(`/api/agents/${agent.id}`).send({ model: 'gpt-6-luna', expected });
  }

  it.each([
    ['without any ACL entry', null],
    ['with VIEW only', PermissionBits.VIEW],
  ])(
    'refuses a caller %s identically for a matching and a stale precondition',
    async (_l, bits) => {
      if (bits != null) await grant(actor, bits);
      const stored = await getAgent({ id: agent.id }, {});

      const matching = await patch(expectedFrom(stored));
      const stale = await patch({ ...expectedFrom(stored), version: 42, model: 'guess' });

      expect(matching.status).toBe(403);
      expect(stale.status).toBe(403);
      expect(stale.body).toEqual(matching.body);
      expect(handlerCalls).toHaveLength(0);
      const after = await getAgent({ id: agent.id }, {});
      expect(after.model).toBe('gpt-5.4-mini');
      expect(after.versions).toHaveLength(1);
    },
  );

  it('lets an editor write with a matching precondition and refuses a stale one with 409', async () => {
    await grant(actor, PermissionBits.VIEW | PermissionBits.EDIT);
    const stored = await getAgent({ id: agent.id }, {});
    await updateAgent({ id: agent.id }, { name: 'edited by owner' }, { updatingUserId: owner.id });

    const stale = await patch(expectedFrom(stored));
    const fresh = await patch(expectedFrom(await getAgent({ id: agent.id }, {})));

    expect(stale.status).toBe(409);
    expect(stale.body.details).toEqual({
      code: 'agent_precondition_failed',
      fields: expect.arrayContaining(['updatedAt', 'version']),
    });
    expect(fresh.status).toBe(200);
    const after = await getAgent({ id: agent.id }, {});
    expect(after.model).toBe('gpt-6-luna');
    expect(after.name).toBe('edited by owner');
  });
});
