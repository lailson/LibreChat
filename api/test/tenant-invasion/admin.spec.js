/* eslint jest/expect-expect: ["warn", { "assertFunctionNames": ["expect", "expectNotFound"] }] */
// The shared setup replaces ~/config with a logger stub; these suites boot the real routes.
jest.unmock('~/config');
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.SEARCH = 'false';
process.env.USE_REDIS = 'false';

const mongoose = require('mongoose');
const { randomUUID } = require('crypto');
const { PrincipalType, PrincipalModel } = require('librechat-data-provider');
const { createHarness } = require('./harness');

/** The same 404 an ID that exists nowhere gets, carrying nothing of B. */
function expectNotFound(response, missing, b) {
  expect(response.status).toBe(404);
  expect(missing.status).toBe(404);
  expect(response.body).toEqual(missing.body);
  expect(response.text).not.toContain(b.marker);
}

/**
 * Admin routes the other suites never mounted (labschat#639): the audit log, the
 * balance audit reconciliation, invites, config overrides and skill sync
 * credentials. Every negative case has a positive twin where B, or the data's
 * owner, makes the same call and it works.
 */
describe('admin routes outside the original harness', () => {
  let harness;
  beforeAll(async () => {
    harness = await createHarness();
  }, 120000);
  afterAll(async () => {
    await harness?.close();
  });

  describe('audit log', () => {
    it('serves B its own chain, entry and export (positive control)', async () => {
      const { b, call } = harness;
      const list = await call(b, 'get', '/api/admin/audit-log');
      expect(list.status).toBe(200);
      expect(list.text).toContain(b.marker);
      const entry = await call(b, 'get', `/api/admin/audit-log/${b.auditId}`);
      expect(entry.status).toBe(200);
      expect(entry.text).toContain(b.marker);
      const csv = await call(b, 'get', '/api/admin/audit-log/export.csv');
      expect(csv.status).toBe(200);
      expect(csv.text).toContain(b.marker);
    });

    it('lists and exports only A chain to A administrator', async () => {
      const { a, b, call } = harness;
      for (const url of ['/api/admin/audit-log', '/api/admin/audit-log/export.csv']) {
        const response = await call(a, 'get', url);
        expect(response.status).toBe(200);
        expect(response.text).toContain(a.marker);
        expect(response.text).not.toContain(b.marker);
        expect(response.text).not.toContain(b.auditId);
      }
    });

    it('reads B entry by ID as absent to A administrator', async () => {
      const { a, b, call } = harness;
      const response = await call(a, 'get', `/api/admin/audit-log/${b.auditId}`);
      const missing = await call(a, 'get', `/api/admin/audit-log/${new mongoose.Types.ObjectId()}`);
      expectNotFound(response, missing, b);
    });

    it('refuses the plain member', async () => {
      const { b, call, plain } = harness;
      const response = await call(plain, 'get', '/api/admin/audit-log');
      expect(response.status).toBe(403);
      expect(response.text).not.toContain(b.marker);
    });
  });

  describe('balance audit reconciliation', () => {
    const reconciled = (body) => body.verificados + body.reconstruidos;
    const entriesFor = (operationId) =>
      harness.models.AuditLog.collection.find({ 'metadata.operationId': operationId }).toArray();

    it('reconciles B own operation into B chain (positive control)', async () => {
      const { b, call } = harness;
      const response = await call(b, 'post', '/api/admin/balance-audit/reconcile', undefined, {
        touches: 'adminbalanceoperations',
      });
      expect(response.status).toBe(200);
      expect(response.body.erros).toBe(0);
      // B's own operation only: the decoy names A's administrator as requester.
      expect(reconciled(response.body)).toBe(1);
      const entries = await entriesFor(b.operationId);
      expect(entries.map((entry) => entry.tenantId)).toEqual([b.tenantId]);
    });

    it('never reads B operation that names A administrator as requester', async () => {
      const { a, b, call } = harness;
      // The snapshot inside call() also holds B's audit chain unchanged.
      const response = await call(a, 'post', '/api/admin/balance-audit/reconcile', undefined, {
        touches: 'adminbalanceoperations',
      });
      expect(response.status).toBe(200);
      expect(response.body.erros).toBe(0);
      expect(reconciled(response.body)).toBe(1);
      expect(await entriesFor(a.operationId)).toHaveLength(1);
      expect(await entriesFor(b.decoyOperationId)).toEqual([]);
      expect(response.text).not.toContain(b.marker);
    });
  });

  describe('invites', () => {
    const invite = (actor) => ({
      _id: new mongoose.Types.ObjectId(),
      tenantId: actor.tenantId,
      userId: new mongoose.Types.ObjectId(),
      email: `spare-${randomUUID()}@invite.test`,
      token: `invite-${randomUUID()}`,
      type: 'invite',
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3600000),
    });

    it('lists B invites to B administrator (positive control)', async () => {
      const { b, call } = harness;
      const response = await call(b.admin, 'get', '/api/admin/invites', undefined, {
        touches: 'tokens',
      });
      expect(response.status).toBe(200);
      expect(response.text).toContain(b.inviteEmail);
    });

    it('lists only A invites to A administrator', async () => {
      const { a, b, call } = harness;
      const response = await call(a.admin, 'get', '/api/admin/invites', undefined, {
        touches: 'tokens',
      });
      expect(response.status).toBe(200);
      expect(response.text).toContain(a.inviteEmail);
      expect(response.text).not.toContain(b.marker);
      expect(response.text).not.toContain(b.inviteId);
    });

    it('revokes B invite only for B, never for A administrator', async () => {
      const { a, b, call, models } = harness;
      const spare = invite(b);
      await models.Token.collection.insertOne(spare);
      const url = `/api/admin/invites/${spare._id}`;
      const response = await call(a.admin, 'delete', url, undefined, { touches: 'tokens' });
      const missing = await call(
        a.admin,
        'delete',
        `/api/admin/invites/${new mongoose.Types.ObjectId()}`,
      );
      expectNotFound(response, missing, b);
      expect(await models.Token.collection.findOne({ _id: spare._id })).not.toBeNull();
      // Positive control: the same request by B's administrator revokes it.
      const own = await call(b.admin, 'delete', url, undefined, { touches: 'tokens' });
      expect(own.status).toBe(200);
      expect(await models.Token.collection.findOne({ _id: spare._id })).toBeNull();
    });

    it('refuses an administrator of A without the legacy ADMIN role', async () => {
      const { a, b, call } = harness;
      const response = await call(a, 'get', '/api/admin/invites');
      expect(response.status).toBe(403);
      expect(response.text).not.toContain(b.marker);
    });
  });

  describe('config overrides', () => {
    const sharedUrl = '/api/admin/config/role/SHARED_ROLE';

    it('serves B its own override (positive control)', async () => {
      const { b, call } = harness;
      const response = await call(b, 'get', sharedUrl, undefined, { touches: 'configs' });
      expect(response.status).toBe(200);
      expect(response.text).toContain(b.marker);
    });

    it.each([['/api/admin/config'], [sharedUrl]])(
      'serves A administrator only A override at %s',
      async (url) => {
        const { a, b, call } = harness;
        const response = await call(a, 'get', url, undefined, { touches: 'configs' });
        expect(response.status).toBe(200);
        expect(response.text).toContain(a.marker);
        expect(response.text).not.toContain(b.marker);
      },
    );

    it('replaces the override of a role both tenants name in A only', async () => {
      const { a, b, call, models } = harness;
      const response = await call(
        a,
        'put',
        sharedUrl,
        { overrides: { interface: { customWelcome: 'tampered' } } },
        { touches: 'configs' },
      );
      expect(response.status).toBe(200);
      expect(response.text).not.toContain(b.marker);
      const rows = await models.Config.collection
        .find({ principalId: 'SHARED_ROLE' })
        .sort({ tenantId: 1 })
        .toArray();
      expect(rows.map((row) => [row.tenantId, row.overrides.interface.customWelcome])).toEqual([
        [a.tenantId, 'tampered'],
        [b.tenantId, b.marker],
      ]);
    });

    it('deletes B override only for B, never for A administrator', async () => {
      const { a, b, call, models } = harness;
      const principalId = `ONLY_B_${randomUUID()}`;
      await models.Config.collection.insertOne({
        tenantId: b.tenantId,
        principalType: PrincipalType.ROLE,
        principalId,
        principalModel: PrincipalModel.ROLE,
        priority: 10,
        overrides: { interface: { customWelcome: b.marker } },
        tombstones: [],
        isActive: true,
        configVersion: 1,
      });
      const url = `/api/admin/config/role/${principalId}`;
      const response = await call(a, 'delete', url, undefined, { touches: 'configs' });
      const missing = await call(a, 'delete', `/api/admin/config/role/MISSING_${randomUUID()}`);
      expectNotFound(response, missing, b);
      // Positive control: the same request by B removes it.
      const own = await call(b, 'delete', url, undefined, { touches: 'configs' });
      expect(own.status).toBe(200);
      expect(await models.Config.collection.findOne({ principalId })).toBeNull();
    });
  });

  describe('skill sync credentials (platform-wide, shared by every tenant)', () => {
    const url = '/api/admin/skills/sync/credentials/invasion';
    const credential = () =>
      harness.models.SkillSyncCredential.collection.findOne({ credentialKey: 'invasion' });

    it('refuses a tenant administrator a write that would reach every tenant', async () => {
      const { a, b, call } = harness;
      for (const method of ['put', 'delete']) {
        const response = await call(a, method, url, { token: 'ghp_invasion' });
        expect(response.status).toBe(403);
        expect(response.text).not.toContain(b.marker);
      }
      expect(await credential()).toBeNull();
    });

    it('lets the platform operator set and remove it (positive control)', async () => {
      const { call, operator } = harness;
      const set = await call(operator, 'put', url, { token: 'ghp_invasion' });
      expect(set.status).toBe(200);
      expect(await credential()).not.toBeNull();
      const removed = await call(operator, 'delete', url);
      expect(removed.status).toBe(200);
      expect(await credential()).toBeNull();
    });
  });
});
