const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels, tenantStorage } = require('@librechat/data-schemas');
const {
  SystemRoles,
  ResourceType,
  AccessRoleIds,
  PrincipalType,
  Permissions,
  PermissionBits,
  PermissionTypes,
} = require('librechat-data-provider');

let mockFlagEnabled = true;
const mockUsers = new Map();

jest.mock('~/server/middleware', () => {
  const { tenantStorage } = require('@librechat/data-schemas');
  const pass = (_req, _res, next) => next();
  return {
    requireJwtAuth: (req, res, next) => {
      const user = mockUsers.get(req.headers['x-test-user']);
      if (!user) return res.status(401).end();
      req.user = user;
      tenantStorage.run({ tenantId: user.tenantId }, async () => next());
    },
    checkBan: pass,
    uaParser: pass,
    canAccessResource: jest.requireActual('~/server/middleware/accessResources/canAccessResource')
      .canAccessResource,
    configMiddleware: jest.requireActual('~/server/middleware/config/app'),
  };
});

/** Only the YAML load is replaced; the config middleware and both flag gates run for real. */
jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn(async () => ({ config: { shareOffers: { enabled: mockFlagEnabled } } })),
}));

const realNow = Date.now;
let clockOffset = 0;
/** The deployment check is memoized; moving the clock past its TTL makes a flip visible. */
function setFlag(enabled) {
  mockFlagEnabled = enabled;
  clockOffset += 60_000;
}
jest.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffset);

let app;
let server;
let db;
let models;
let agent;
let owner;
let viewer;
let outsider;

const inTenant = (tenantId, fn) => tenantStorage.run({ tenantId }, fn);
const as = (user) => ({ 'x-test-user': user.id });

async function createUser(tenantId, name, role = SystemRoles.USER) {
  const doc = await inTenant(tenantId, () =>
    models.User.create({ name, email: `${name}@${tenantId}.test`, provider: 'local', role }),
  );
  const user = { id: String(doc._id), _id: doc._id, name, role, tenantId };
  mockUsers.set(user.id, user);
  return user;
}

function send(body = {}) {
  return request(app)
    .post('/api/shareOffers')
    .set(as(owner))
    .send({
      resourceType: ResourceType.AGENT,
      resourceId: String(agent._id),
      recipientId: viewer.id,
      accessRoleId: AccessRoleIds.AGENT_VIEWER,
      ...body,
    });
}

const chat = (user) =>
  request(app)
    .post('/v1/chat/completions')
    .set(as(user))
    .send({ model: agent.id, messages: [{ role: 'user', content: 'hi' }] });

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  models = createModels(mongoose);
  await Promise.all(Object.values(models).map((model) => model.init()));
  db = require('~/models');
  const { createCheckRemoteAgentAccess } = require('@librechat/api');
  const { getEffectivePermissions } = require('~/server/services/PermissionService');
  const checkAgentPermission = createCheckRemoteAgentAccess({
    getAgent: db.getAgent,
    getEffectivePermissions,
  });

  app = express();
  app.use(express.json());
  app.use('/api/permissions', require('~/server/routes/accessPermissions'));
  app.use('/api/shareOffers', require('~/server/routes/shareOffers'));
  app.use('/v1', require('~/server/middleware').requireJwtAuth);
  app.post('/v1/chat/completions', checkAgentPermission, (_req, res) =>
    res.status(200).json({ object: 'chat.completion' }),
  );
});

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  setFlag(true);
  mockUsers.clear();
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  await db.initializeRoles();
  await db.seedDefaultRoles();
  await inTenant('a', () =>
    db.updateAccessPermissions(SystemRoles.USER, {
      [PermissionTypes.AGENTS]: { [Permissions.SHARE]: true },
    }),
  );
  owner = await createUser('a', 'owner');
  viewer = await createUser('a', 'viewer');
  outsider = await createUser('b', 'outsider');
  agent = await inTenant('a', () =>
    db.createAgent({
      id: `agent_${new mongoose.Types.ObjectId()}`,
      name: 'Shared agent',
      provider: 'openai',
      model: 'gpt-4',
      author: owner.id,
    }),
  );
  const ownerRole = await inTenant('a', () => db.findRoleByIdentifier(AccessRoleIds.AGENT_OWNER));
  await inTenant('a', () =>
    Promise.all(
      [ResourceType.AGENT, ResourceType.REMOTE_AGENT].map((resourceType) =>
        models.AclEntry.create({
          principalType: PrincipalType.USER,
          principalModel: 'User',
          principalId: owner._id,
          resourceType,
          resourceId: agent._id,
          permBits:
            PermissionBits.VIEW |
            PermissionBits.EDIT |
            PermissionBits.DELETE |
            PermissionBits.SHARE,
          roleId: ownerRole._id,
          grantedBy: owner._id,
        }),
      ),
    ),
  );
});

describe('share offer routes', () => {
  it('runs send, accept, chat as viewer, revoke, then denies chat', async () => {
    expect((await chat(viewer)).status).toBe(403);

    const sent = await send();
    expect(sent.status).toBe(201);
    const { offerId } = sent.body;

    const inbox = await request(app).get('/api/shareOffers/inbox').set(as(viewer));
    expect(inbox.status).toBe(200);
    expect(inbox.body.offers).toEqual([
      expect.objectContaining({
        id: offerId,
        status: 'pending',
        version: 0,
        senderName: 'owner',
        resourceName: 'Shared agent',
        accessRoleId: AccessRoleIds.AGENT_VIEWER,
      }),
    ]);
    expect((await chat(viewer)).status).toBe(403);

    const accepted = await request(app)
      .post(`/api/shareOffers/${offerId}/accept`)
      .set(as(viewer))
      .send({ version: 0 });
    expect(accepted.body).toEqual({ status: 'accepted', version: 1 });
    expect((await chat(viewer)).status).toBe(200);

    const listed = await request(app)
      .get(`/api/permissions/${ResourceType.AGENT}/${agent._id}`)
      .set(as(owner));
    expect(listed.body.principals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: viewer.id,
          accessRoleId: AccessRoleIds.AGENT_VIEWER,
          shareOfferId: offerId,
          shareOfferVersion: 1,
        }),
      ]),
    );

    const stale = await request(app)
      .delete(`/api/shareOffers/${offerId}`)
      .set(as(owner))
      .send({ version: 0 });
    expect(stale.status).toBe(409);
    const revoked = await request(app)
      .delete(`/api/shareOffers/${offerId}`)
      .set(as(owner))
      .send({ version: 1 });
    expect(revoked.body).toEqual({ status: 'revoked', version: 2 });
    expect((await chat(viewer)).status).toBe(403);
  });

  it('lists an undecided offer in the sharing dialog so its sender can cancel it', async () => {
    const sent = await send();
    const listed = await request(app)
      .get(`/api/permissions/${ResourceType.AGENT}/${agent._id}`)
      .set(as(owner));
    expect(listed.body.principals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: viewer.id,
          accessRoleId: AccessRoleIds.AGENT_VIEWER,
          shareOfferId: sent.body.offerId,
          shareOfferVersion: 0,
          shareOfferStatus: 'pending',
        }),
      ]),
    );
    const cancelled = await request(app)
      .delete(`/api/shareOffers/${sent.body.offerId}`)
      .set(as(owner))
      .send({ version: 0 });
    expect(cancelled.body).toEqual({ status: 'cancelled', version: 1 });
    const after = await request(app)
      .get(`/api/permissions/${ResourceType.AGENT}/${agent._id}`)
      .set(as(owner));
    expect(after.body.principals.some((principal) => principal.id === viewer.id)).toBe(false);
  });

  it('declines, keeps a duplicate send idempotent, and refuses a stale decision', async () => {
    const first = await send();
    const again = await send();
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ offerId: first.body.offerId, status: 'pending' });

    const url = `/api/shareOffers/${first.body.offerId}`;
    const declined = await request(app).post(`${url}/decline`).set(as(viewer)).send({ version: 0 });
    expect(declined.body).toEqual({ status: 'declined', version: 1 });
    const late = await request(app).post(`${url}/accept`).set(as(viewer)).send({ version: 0 });
    expect(late.status).toBe(409);
    expect((await chat(viewer)).status).toBe(403);
    expect((await request(app).get('/api/shareOffers/inbox').set(as(viewer))).body.offers).toEqual(
      [],
    );
  });

  it('re-asks an undecided offer with a new role in place and refuses the stale consent', async () => {
    const first = await send();
    const changed = await send({ accessRoleId: AccessRoleIds.AGENT_EDITOR });
    expect(changed.status).toBe(200);
    expect(changed.body).toEqual({ offerId: first.body.offerId, status: 'pending', version: 1 });
    const url = `/api/shareOffers/${first.body.offerId}`;
    expect(
      (await request(app).post(`${url}/accept`).set(as(viewer)).send({ version: 0 })).status,
    ).toBe(409);
    const accepted = await request(app).post(`${url}/accept`).set(as(viewer)).send({ version: 1 });
    expect(accepted.body).toEqual({ status: 'accepted', version: 2 });
    const editorRole = await inTenant('a', () =>
      db.findRoleByIdentifier(AccessRoleIds.AGENT_EDITOR),
    );
    const stored = await inTenant('a', () => models.ShareOffer.findById(first.body.offerId).lean());
    expect(String(stored.requestedRoleId)).toBe(String(editorRole._id));
  });

  it('refuses an accept whose role was read at another version', async () => {
    const first = await send({ accessRoleId: AccessRoleIds.AGENT_EDITOR });
    const { offerId } = first.body;
    /** The accept reads the editor offer, then a re-ask to viewer lands before its CAS. */
    const original = db.findShareOffer;
    const spy = jest.spyOn(db, 'findShareOffer').mockImplementationOnce(async (id) => {
      const stale = await original(id);
      expect((await send()).body).toMatchObject({ offerId, version: 1 });
      return stale;
    });
    const res = await request(app)
      .post(`/api/shareOffers/${offerId}/accept`)
      .set(as(viewer))
      .send({ version: 1 });
    spy.mockRestore();
    expect(res.status).toBe(409);
    expect(await inTenant('a', () => models.ShareGrant.countDocuments({}))).toBe(0);
    const accepted = await request(app)
      .post(`/api/shareOffers/${offerId}/accept`)
      .set(as(viewer))
      .send({ version: 1 });
    expect(accepted.body).toEqual({ status: 'accepted', version: 2 });
    const grants = await inTenant('a', () => models.ShareGrant.find({}).lean());
    expect(grants.map((grant) => grant.permBits)).toEqual([
      PermissionBits.VIEW,
      PermissionBits.VIEW,
    ]);
    const retry = await request(app)
      .post(`/api/shareOffers/${offerId}/accept`)
      .set(as(viewer))
      .send({ version: 1 });
    expect(retry.body).toEqual({ status: 'accepted', version: 2 });
  });

  it('makes the sharer who re-asks with another role the sender the accept checks', async () => {
    const coSharer = await createUser('a', 'co-sharer');
    const ownerRole = await inTenant('a', () => db.findRoleByIdentifier(AccessRoleIds.AGENT_OWNER));
    const shareRow = (user, resourceType) => ({
      principalType: PrincipalType.USER,
      principalModel: 'User',
      principalId: user._id,
      resourceType,
      resourceId: agent._id,
      permBits: PermissionBits.VIEW | PermissionBits.SHARE,
      roleId: ownerRole._id,
      grantedBy: owner._id,
    });
    await inTenant('a', () =>
      models.AclEntry.create([
        shareRow(coSharer, ResourceType.AGENT),
        shareRow(coSharer, ResourceType.REMOTE_AGENT),
      ]),
    );
    const first = await send();
    const { offerId } = first.body;
    const changed = await request(app)
      .post('/api/shareOffers')
      .set(as(coSharer))
      .send({
        resourceType: ResourceType.AGENT,
        resourceId: String(agent._id),
        recipientId: viewer.id,
        accessRoleId: AccessRoleIds.AGENT_EDITOR,
      });
    expect(changed.body).toEqual({ offerId, status: 'pending', version: 1 });
    const stored = await inTenant('a', () => models.ShareOffer.findById(offerId).lean());
    expect(String(stored.senderId)).toBe(coSharer.id);
    /** The first sender can no longer share; the request the recipient sees is the co-sharer's. */
    await inTenant('a', () => models.AclEntry.deleteMany({ principalId: owner._id }));
    const accepted = await request(app)
      .post(`/api/shareOffers/${offerId}/accept`)
      .set(as(viewer))
      .send({ version: 1 });
    expect(accepted.body).toEqual({ status: 'accepted', version: 2 });
  });

  it('converges concurrent senders with different roles on one live offer', async () => {
    const roles = [AccessRoleIds.AGENT_VIEWER, AccessRoleIds.AGENT_EDITOR];
    const replies = await Promise.all(
      Array.from({ length: 6 }, (_, index) => send({ accessRoleId: roles[index % 2] })),
    );
    const ok = replies.filter((reply) => reply.status === 200 || reply.status === 201);
    expect(ok.length).toBeGreaterThan(0);
    const live = await inTenant('a', () =>
      models.ShareOffer.find({ status: { $in: ['pending', 'deferred'] } }).lean(),
    );
    expect(live).toHaveLength(1);
    expect(new Set(ok.map((reply) => reply.body.offerId))).toEqual(new Set([String(live[0]._id)]));
  });

  it('pages the inbox past the first 50 offers and rejects a malformed cursor', async () => {
    await inTenant('a', () =>
      models.ShareOffer.insertMany(
        Array.from({ length: 51 }, () => ({
          resourceType: ResourceType.AGENT,
          resourceId: new mongoose.Types.ObjectId(),
          recipientId: viewer._id,
          senderId: owner._id,
          requestedRoleId: new mongoose.Types.ObjectId(),
          status: 'pending',
        })),
      ),
    );
    const inbox = (query = {}) =>
      request(app).get('/api/shareOffers/inbox').query(query).set(as(viewer));
    const first = await inbox();
    expect(first.body.offers).toHaveLength(50);
    expect(typeof first.body.nextCursor).toBe('string');
    const second = await inbox({ cursor: first.body.nextCursor });
    expect(second.body.offers).toHaveLength(1);
    expect(second.body.nextCursor).toBeUndefined();
    const ids = new Set([...first.body.offers, ...second.body.offers].map((offer) => offer.id));
    expect(ids.size).toBe(51);
    expect((await inbox({ cursor: 'not-a-cursor' })).status).toBe(400);
  });

  it('defers until a future time and lets only the recipient decide', async () => {
    const { offerId } = (await send()).body;
    const url = `/api/shareOffers/${offerId}`;
    expect(
      (await request(app).post(`${url}/accept`).set(as(owner)).send({ version: 0 })).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post(`${url}/defer`)
          .set(as(viewer))
          .send({ version: 0, remindAt: '2000-01-01T00:00:00Z' })
      ).status,
    ).toBe(400);
    const remindAt = new Date(Date.now() + 86_400_000).toISOString();
    const deferred = await request(app)
      .post(`${url}/defer`)
      .set(as(viewer))
      .send({ version: 0, remindAt });
    expect(deferred.body).toEqual({ status: 'deferred', version: 1 });
  });

  it('refuses a recipient whose account is being deleted, for offers and direct grants', async () => {
    const admin = await createUser('a', 'fence-admin', SystemRoles.ADMIN);
    await inTenant('a', () => db.beginAgentTriggerUserDeletion(viewer.id, new Date()));
    const sent = await send();
    expect(sent.status).toBe(403);
    expect(sent.body).toEqual({ error: 'RECIPIENT_NOT_ALLOWED' });
    const direct = await request(app)
      .post('/api/permissions/admin-direct')
      .set(as(admin))
      .send({
        resourceType: ResourceType.AGENT,
        resourceId: String(agent._id),
        recipientId: viewer.id,
        accessRoleId: AccessRoleIds.AGENT_VIEWER,
      });
    expect(direct.status).toBe(403);
    expect(await inTenant('a', () => models.ShareOffer.countDocuments({}))).toBe(0);
  });

  it('refuses cross-tenant recipients and hides offers from other tenants', async () => {
    const crossed = await send({ recipientId: outsider.id });
    expect(crossed.status).toBe(403);
    expect(crossed.body).toEqual({ error: 'RECIPIENT_NOT_ALLOWED' });

    const { offerId } = (await send()).body;
    for (const path of ['accept', 'decline']) {
      const res = await request(app)
        .post(`/api/shareOffers/${offerId}/${path}`)
        .set(as(outsider))
        .send({ version: 0 });
      expect(res.status).toBe(404);
    }
    const revoke = await request(app)
      .delete(`/api/shareOffers/${offerId}`)
      .set(as(outsider))
      .send({ version: 0 });
    expect(revoke.status).toBe(404);
  });

  it('answers a non-participant revoke the same with or without a version', async () => {
    const intruder = await createUser('a', 'intruder');
    const { offerId } = (await send()).body;
    const unknown = String(new mongoose.Types.ObjectId());
    const replies = await Promise.all(
      [offerId, unknown].flatMap((id) =>
        [{}, { version: 0 }].map((body) =>
          request(app).delete(`/api/shareOffers/${id}`).set(as(intruder)).send(body),
        ),
      ),
    );
    expect(replies.map((reply) => [reply.status, reply.body])).toEqual(
      Array(4).fill([404, { error: 'NOT_FOUND' }]),
    );
  });

  it('rejects senders without share access and owner roles', async () => {
    const intruder = await createUser('a', 'intruder');
    const denied = await request(app)
      .post('/api/shareOffers')
      .set(as(intruder))
      .send({
        resourceType: ResourceType.AGENT,
        resourceId: String(agent._id),
        recipientId: viewer.id,
        accessRoleId: AccessRoleIds.AGENT_VIEWER,
      });
    expect(denied.status).toBe(403);
    expect((await send({ accessRoleId: AccessRoleIds.AGENT_OWNER })).status).toBe(400);
  });

  it('falls through to the default 404 while the flag is off', async () => {
    setFlag(false);
    const res = await send();
    expect(res.status).toBe(404);
    expect(res.body).toEqual({});
    const anonymous = await request(app).get('/api/shareOffers/inbox');
    expect(anonymous.status).toBe(404);
    expect(anonymous.body).toEqual({});
    expect(
      (await request(app).post('/api/permissions/admin-direct').set(as(owner)).send({})).status,
    ).toBe(404);
  });

  it('withdraws accepted access while the flag is off and restores it when it is on', async () => {
    const { offerId } = (await send()).body;
    await request(app)
      .post(`/api/shareOffers/${offerId}/accept`)
      .set(as(viewer))
      .send({ version: 0 });
    expect((await chat(viewer)).status).toBe(200);
    setFlag(false);
    expect((await chat(viewer)).status).toBe(403);
    setFlag(true);
    expect((await chat(viewer)).status).toBe(200);
  });

  it('offers editor+insights to admins only (INSIGHTS_ADMIN_ONLY)', async () => {
    const insightsRecipient = await createUser('a', 'insights-recipient');
    const admin = await createUser('a', 'insights-admin', SystemRoles.ADMIN);
    const insightsOwnerRole = await inTenant('a', () =>
      db.findRoleByIdentifier(AccessRoleIds.AGENT_OWNER),
    );
    await inTenant('a', () =>
      models.AclEntry.create({
        principalType: PrincipalType.USER,
        principalModel: 'User',
        principalId: admin._id,
        resourceType: ResourceType.AGENT,
        resourceId: agent._id,
        permBits:
          PermissionBits.VIEW | PermissionBits.EDIT | PermissionBits.DELETE | PermissionBits.SHARE,
        roleId: insightsOwnerRole._id,
        grantedBy: owner._id,
      }),
    );

    // Non-admin sharers cannot offer the insights-carrying role.
    const refused = await send({
      recipientId: insightsRecipient.id,
      accessRoleId: AccessRoleIds.AGENT_EDITOR_INSIGHTS,
    });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe('INSIGHTS_ADMIN_ONLY');

    // An admin can, and accepting grants access with the insights bit.
    const sent = await request(app)
      .post('/api/shareOffers')
      .set(as(admin))
      .send({
        resourceType: ResourceType.AGENT,
        resourceId: String(agent._id),
        recipientId: insightsRecipient.id,
        accessRoleId: AccessRoleIds.AGENT_EDITOR_INSIGHTS,
      });
    expect(sent.status).toBe(201);
    const { offerId } = sent.body;
    const accepted = await request(app)
      .post(`/api/shareOffers/${offerId}/accept`)
      .set(as(insightsRecipient))
      .send({ version: 0 });
    expect(accepted.status).toBe(200);
    // The insights bit is admin-masked in the recipient's own /effective
    // (maskAgentInsightsBit), so prove the grant landed with its bits instead.
    const grant = await inTenant('a', () =>
      models.ShareGrant.findOne({
        recipientId: insightsRecipient._id,
        resourceType: ResourceType.AGENT,
        revokedAt: { $exists: false },
      }).lean(),
    );
    expect(grant?.permBits).toBe(19);
  });

  it('blocks direct ACL grants on agents while offers are enabled', async () => {
    const body = {
      updated: [
        { type: PrincipalType.USER, id: viewer.id, accessRoleId: AccessRoleIds.AGENT_VIEWER },
      ],
    };
    const blocked = await request(app)
      .put(`/api/permissions/${ResourceType.AGENT}/${agent._id}`)
      .set(as(owner))
      .send(body);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toBe('SHARE_OFFER_REQUIRED');
  });
});

describe('admin-direct grants', () => {
  let admin;
  beforeEach(async () => {
    admin = await createUser('a', 'admin', SystemRoles.ADMIN);
  });
  const direct = (user) =>
    request(app)
      .post('/api/permissions/admin-direct')
      .set(as(user))
      .send({
        resourceType: ResourceType.AGENT,
        resourceId: String(agent._id),
        recipientId: viewer.id,
        accessRoleId: AccessRoleIds.AGENT_VIEWER,
      });

  const outcomes = () =>
    inTenant('a', async () =>
      (
        await models.AuditLog.find({ action: 'permission.share_admin_direct' })
          .sort({ seq: 1 })
          .lean()
      ).map((entry) => [entry.outcome, entry.metadata.offerId]),
    );

  it('records intent before the grant and success after it, and refuses non-admins', async () => {
    expect((await direct(owner)).status).toBe(403);
    const granted = await direct(admin);
    expect(granted.status).toBe(201);
    expect((await chat(viewer)).status).toBe(200);
    const audit = await inTenant('a', () =>
      models.AuditLog.findOne({ action: 'permission.share_admin_direct' }).lean(),
    );
    expect(audit).toMatchObject({
      target: expect.objectContaining({ id: String(agent._id) }),
      metadata: expect.objectContaining({ offerId: granted.body.offerId, principalId: viewer.id }),
    });
    expect(await outcomes()).toEqual([
      ['pending', granted.body.offerId],
      ['success', granted.body.offerId],
    ]);
  });

  it('grants nothing when the audit entry cannot be stored', async () => {
    const spy = jest.spyOn(db, 'recordAuditEntry').mockRejectedValueOnce(new Error('down'));
    const res = await direct(admin);
    spy.mockRestore();
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'AUDIT_UNAVAILABLE' });
    expect((await chat(viewer)).status).toBe(403);
    expect(await inTenant('a', () => models.ShareOffer.countDocuments({}))).toBe(0);
  });

  it('cannot reach a resource in another tenant', async () => {
    const foreign = await inTenant('b', () =>
      db.createAgent({
        id: `agent_${new mongoose.Types.ObjectId()}`,
        name: 'Foreign agent',
        provider: 'openai',
        model: 'gpt-4',
        author: outsider.id,
      }),
    );
    const res = await request(app)
      .post('/api/permissions/admin-direct')
      .set(as(admin))
      .send({
        resourceType: ResourceType.AGENT,
        resourceId: String(foreign._id),
        recipientId: viewer.id,
        accessRoleId: AccessRoleIds.AGENT_VIEWER,
      });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'RESOURCE_NOT_FOUND' });
    expect(await inTenant('a', () => models.ShareOffer.countDocuments({}))).toBe(0);
    expect(await inTenant('b', () => models.ShareOffer.countDocuments({}))).toBe(0);
  });

  it('withdraws a grant that fails part way and records the failure', async () => {
    const original = models.ShareGrant.updateOne.bind(models.ShareGrant);
    const spy = jest
      .spyOn(models.ShareGrant, 'updateOne')
      .mockImplementation((filter, ...rest) =>
        filter?.resourceType === ResourceType.REMOTE_AGENT
          ? Promise.reject(new Error('partial grant'))
          : original(filter, ...rest),
      );
    const res = await direct(admin);
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect((await chat(viewer)).status).toBe(403);
    const [offer] = await inTenant('a', () => models.ShareOffer.find({}).lean());
    expect(offer.status).toBe('revoked');
    expect(await outcomes()).toEqual([
      ['pending', String(offer._id)],
      ['failure', String(offer._id)],
    ]);
  });

  it('records a grant that failed and could not be withdrawn as unknown and critical', async () => {
    const originalGrant = models.ShareGrant.updateOne.bind(models.ShareGrant);
    const grantSpy = jest
      .spyOn(models.ShareGrant, 'updateOne')
      .mockImplementation((filter, ...rest) =>
        filter?.resourceType === ResourceType.REMOTE_AGENT
          ? Promise.reject(new Error('partial grant'))
          : originalGrant(filter, ...rest),
      );
    const offerSpy = jest
      .spyOn(models.ShareOffer, 'updateOne')
      .mockRejectedValue(new Error('db down'));
    const res = await direct(admin);
    grantSpy.mockRestore();
    offerSpy.mockRestore();
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'SHARE_OFFER_ROLLBACK_FAILED' });
    const [offer] = await inTenant('a', () => models.ShareOffer.find({}).lean());
    expect(offer.status).toBe('admin_direct');
    expect(await outcomes()).toEqual([
      ['pending', String(offer._id)],
      ['unknown', String(offer._id)],
    ]);
    const entry = await inTenant('a', () => models.AuditLog.findOne({ outcome: 'unknown' }).lean());
    expect(entry).toMatchObject({
      severity: 'critical',
      metadata: expect.objectContaining({ reason: 'ROLLBACK_FAILED' }),
    });
  });
});

describe('public sharing while offers are on (task #631)', () => {
  let admin;
  const publish = (user, resourceId = agent._id) =>
    request(app)
      .put(`/api/permissions/${ResourceType.AGENT}/${resourceId}`)
      .set(as(user))
      .send({ public: true, publicAccessRoleId: AccessRoleIds.AGENT_VIEWER });
  const unpublish = (user) =>
    request(app)
      .put(`/api/permissions/${ResourceType.AGENT}/${agent._id}`)
      .set(as(user))
      .send({ public: false });
  const publicEntries = (tenantId, resourceId = agent._id) =>
    inTenant(tenantId, () =>
      models.AclEntry.countDocuments({ principalType: PrincipalType.PUBLIC, resourceId }),
    );

  beforeEach(async () => {
    admin = await createUser('a', 'admin', SystemRoles.ADMIN);
    /** The owner's role may share publicly, so only the offer-mode rule can refuse it. */
    await inTenant('a', () =>
      db.updateAccessPermissions(SystemRoles.USER, {
        [PermissionTypes.AGENTS]: { [Permissions.SHARE]: true, [Permissions.SHARE_PUBLIC]: true },
      }),
    );
  });

  it('refuses the owner and lets an admin of the tenant publish and unpublish', async () => {
    const refused = await publish(owner);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe('PUBLIC_SHARE_ADMIN_ONLY');
    expect(await publicEntries('a')).toBe(0);

    expect((await publish(admin)).status).toBe(200);
    expect(await publicEntries('a')).toBe(1);

    expect((await unpublish(admin)).status).toBe(200);
    expect(await publicEntries('a')).toBe(0);
  });

  it('lets the owner unpublish, which only narrows access', async () => {
    expect((await publish(admin)).status).toBe(200);
    expect(await publicEntries('a')).toBe(1);

    expect((await unpublish(owner)).status).toBe(200);
    expect(await publicEntries('a')).toBe(0);
  });

  it('keeps an admin of another tenant away from the resource', async () => {
    const foreignAdmin = await createUser('b', 'foreign-admin', SystemRoles.ADMIN);
    expect((await publish(foreignAdmin)).status).toBe(404);
    expect((await unpublish(foreignAdmin)).status).toBe(404);
    expect(await publicEntries('a')).toBe(0);
  });

  it('lets the owner publish as before when offers are off', async () => {
    setFlag(false);
    expect((await publish(owner)).status).toBe(200);
    expect(await publicEntries('a')).toBe(1);
  });
});
