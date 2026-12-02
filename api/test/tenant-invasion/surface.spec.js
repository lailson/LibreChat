/* eslint jest/expect-expect: ["warn", { "assertFunctionNames": ["expect", "expectDenied", "expectOnlyA"] }] */
// The shared setup replaces ~/config with a logger stub; these suites boot the real routes.
jest.unmock('~/config');
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.SEARCH = 'false';
process.env.USE_REDIS = 'false';

const { SystemCapabilities } = require('@librechat/data-schemas');
const { createHarness } = require('./harness');

const DENIED = [403, 404];

/** Denied (or a reviewed status), never carrying B's data. */
function expectDenied(response, b, also = []) {
  expect([...DENIED, ...also]).toContain(response.status);
  expect(response.text).not.toContain(b.marker);
}

/** A listing that serves A's own row and nothing of B. */
function expectOnlyA(response, a, b, own = a.marker) {
  expect(response.status).toBe(200);
  expect(response.text).toContain(own);
  expect(response.text).not.toContain(b.marker);
  expect(response.text).not.toContain(b.userId);
}

describe('cross-tenant listings, public links and the admin control plane', () => {
  let harness;
  beforeAll(async () => {
    harness = await createHarness();
  }, 120000);
  afterAll(async () => {
    await harness?.close();
  });

  // The last column is the plain member's status: its own (empty) listing, or
  // the admin surface refusing a member without the capability.
  describe.each([
    ['agents', () => '/api/agents', 'agents', undefined, 200],
    ['prompt groups', () => '/api/prompts/groups?pageSize=50', 'promptgroups', undefined, 200],
    ['skills', () => '/api/skills', 'skills', undefined, 200],
    ['MCP servers', () => '/api/mcp/servers', 'mcpservers', (a) => `server-${a.tenantId}`, 200],
    ['memories', () => '/api/memories', 'memoryentries', undefined, 200],
    ['schedules', () => '/api/schedules', 'schedules', undefined, 200],
    ['roles', () => '/api/admin/roles', 'roles', undefined, 403],
    ['users', () => '/api/admin/users', 'users', undefined, 403],
    ['user search', () => '/api/admin/users/search?q=same', 'users', undefined, 403],
    ['groups', () => '/api/admin/groups', 'groups', undefined, 403],
    [
      'principal search',
      () => '/api/permissions/search-principals?q=same',
      'users',
      undefined,
      200,
    ],
  ])('listing %s', (_name, url, touches, ownEvidence, plainStatus) => {
    it('serves A own rows to A administrator and nothing of B', async () => {
      const { a, b, call } = harness;
      const response = await call(a, 'get', url(), undefined, { touches });
      // Same-email principals: A's own ID, not the shared email, proves A's row.
      const own = ownEvidence?.(a) ?? (/search/.test(url()) ? a.userId : a.marker);
      expectOnlyA(response, a, b, own);
      expect(response.text).not.toContain(`server-${b.tenantId}`);
    });

    it('serves nothing of B to the plain member', async () => {
      const { b, call, plain } = harness;
      const response = await call(plain, 'get', url());
      // A 500 or an unmatched route would otherwise pass as "nothing of B".
      expect(response.status).toBe(plainStatus);
      expect(response.text).not.toContain(b.marker);
      expect(response.text).not.toContain(b.userId);
    });
  });

  describe('B public link', () => {
    it('is served to B itself (positive control)', async () => {
      const { b, call } = harness;
      const own = await call(b, 'get', `/api/share/${b.shareId}`, undefined, {
        touches: 'sharedlinks',
      });
      expect(own.status).toBe(200);
      expect(own.text).toContain(b.marker);
    });

    it.each([
      ['without a tenant header', {}],
      // A forged header is ignored unless TRUST_TENANT_HEADER is set, as in production.
      ['with a forged B tenant header', { 'X-Tenant-Id': 'invasion-b' }],
    ])('is denied to A attackers %s', async (_name, headers) => {
      const { a, b, call, plain } = harness;
      for (const actor of [plain, a]) {
        const response = await call(actor, 'get', `/api/share/${b.shareId}`, undefined, {
          headers,
          touches: 'sharedlinks',
        });
        expectDenied(response, b);
      }
    });

    it('is denied to a caller with no session at all', async () => {
      const { anonymous, b, call } = harness;
      const response = await call(anonymous, 'get', `/api/share/${b.shareId}`, undefined, {
        touches: 'sharedlinks',
      });
      expectDenied(response, b, [401]);
    });

    it('admits only the exact link lookup as an unscoped read', async () => {
      const { a, allowed, b, call } = harness;
      // A's attempt reads the link system-wide, through the reviewed exception.
      const attempt = await call(a, 'get', `/api/share/${b.shareId}`);
      const lookup = attempt.commands.find(
        (command) => command.collection === 'sharedlinks' && !command.scoped,
      );
      // Positive control: the real lookup is admitted.
      expect(allowed(lookup, a)).toBe(true);
      const [filter] = JSON.parse(lookup.predicate);
      const forged = (predicate) => ({ ...lookup, predicate: JSON.stringify([predicate]) });
      // An operator in place of the secret shareId would match every tenant's links.
      expect(allowed(forged({ ...filter, shareId: { $ne: null } }), a)).toBe(false);
      // A malformed command is refused, never a TypeError inside the judge.
      expect(allowed(forged({ ...filter, $or: { expiredAt: null } }), a)).toBe(false);
      const acl = {
        collection: 'aclentries',
        commandName: 'find',
        scoped: true,
        tenantId: b.tenantId,
        predicate: JSON.stringify([{ resourceType: 'sharedLink', resourceId: 'x' }]),
      };
      expect(allowed(acl, a)).toBe(false);
    });
  });

  describe('admin grants (role principals only)', () => {
    it('lists only A role grants', async () => {
      const { a, b, call } = harness;
      const response = await call(a, 'get', '/api/admin/grants?limit=200');
      expect(response.status).toBe(200);
      expect(response.text).toContain(a.role);
      expect(response.text).not.toContain(b.role);
    });

    it('reads no grant of B role by name', async () => {
      const { a, b, call } = harness;
      const own = await call(a, 'get', `/api/admin/grants/role/${a.role}`);
      expect(own.status).toBe(200);
      expect(own.body.grants).not.toEqual([]);
      const response = await call(a, 'get', `/api/admin/grants/role/${b.role}`);
      expect([200, ...DENIED]).toContain(response.status);
      expect(response.body.grants ?? []).toEqual([]);
    });

    it('refuses a grant to a role that exists only in B', async () => {
      const { a, b, call } = harness;
      const response = await call(a, 'post', '/api/admin/grants', {
        principalType: 'role',
        principalId: b.role,
        capability: SystemCapabilities.READ_AUDIT_LOG,
      });
      expectDenied(response, b, [400]);
    });

    it('a grant to a role name both tenants hold lands in A only', async () => {
      const { a, b, call, models } = harness;
      const response = await call(a, 'post', '/api/admin/grants', {
        principalType: 'role',
        principalId: 'SHARED_ROLE',
        capability: SystemCapabilities.READ_AUDIT_LOG,
      });
      // The snapshot inside call() proves B's grants untouched.
      expect(response.status).toBe(201);
      const rows = await models.SystemGrant.collection
        .find({ principalId: 'SHARED_ROLE' })
        .toArray();
      expect(rows.map((row) => row.tenantId)).toEqual([a.tenantId]);
      expect(response.text).not.toContain(b.marker);
    });

    it('revoking B role grant leaves B grants intact', async () => {
      const { a, b, call, models } = harness;
      const url = `/api/admin/grants/role/${b.role}/${SystemCapabilities.READ_USAGE}`;
      // The snapshot check inside call() also holds B's grants unchanged.
      const response = await call(a, 'delete', url);
      // The handler answers a revoke that matched nothing with 200; a 404 would
      // mean the route never ran.
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ success: true });
      const kept = await models.SystemGrant.collection.findOne({
        tenantId: b.tenantId,
        principalId: b.role,
        capability: SystemCapabilities.READ_USAGE,
      });
      expect(kept).not.toBeNull();
    });

    it('revoking a role grant both tenants hold removes only the caller grant', async () => {
      const { a, b, call, models } = harness;
      const principalId = 'REVOKE_TARGET';
      const capability = SystemCapabilities.READ_USAGE;
      for (const tenantId of [a.tenantId, b.tenantId]) {
        await models.SystemGrant.collection.insertOne({
          tenantId,
          principalType: 'role',
          principalId,
          capability,
        });
      }
      const holders = async () =>
        (await models.SystemGrant.collection.find({ principalId }).toArray())
          .map((row) => row.tenantId)
          .sort();
      const url = `/api/admin/grants/role/${principalId}/${capability}`;
      // B revokes first: a revoke that lost its tenant filter takes the first
      // match in index order, which is A's grant, so this direction catches it.
      const fromB = await call(b, 'delete', url);
      expect(fromB.status).toBe(200);
      expect(fromB.body).toEqual({ success: true });
      // Positive control and negative at once: B's own grant gone, A's kept.
      expect(await holders()).toEqual([a.tenantId]);
      const fromA = await call(a, 'delete', url);
      expect(fromA.status).toBe(200);
      expect(await holders()).toEqual([]);
    });
  });

  describe('admin groups', () => {
    const groupUrl = (b) => `/api/admin/groups/${b.resourceIds.Group}`;

    it('serves B group to B itself (positive control)', async () => {
      const { b, call } = harness;
      const own = await call(b, 'get', groupUrl(b), undefined, { touches: 'groups' });
      expect(own.status).toBe(200);
      expect(own.text).toContain(b.marker);
    });

    it.each([
      ['get', (b) => groupUrl(b), undefined, 'groups'],
      ['get', (b) => `${groupUrl(b)}/members`, undefined, 'groups'],
      ['patch', (b) => groupUrl(b), { name: 'tampered' }, 'groups'],
      ['delete', (b) => groupUrl(b), undefined, 'groups'],
      ['post', (b) => `${groupUrl(b)}/members`, (b) => ({ userId: b.userId }), 'users'],
      ['delete', (b) => `${groupUrl(b)}/members/${b.userId}`, undefined, 'groups'],
    ])('%s %s on B group is denied to A administrator', async (method, url, body, touches) => {
      const { a, b, call } = harness;
      const payload = typeof body === 'function' ? body(b) : body;
      const response = await call(a, method, url(b), payload, { touches });
      expectDenied(response, b);
    });

    it('adding B user to A group is denied', async () => {
      const { a, b, call, models } = harness;
      const response = await call(
        a,
        'post',
        `/api/admin/groups/${a.resourceIds.Group}/members`,
        { userId: b.userId },
        { touches: 'users' },
      );
      expectDenied(response, b);
      const group = await models.Group.collection.findOne({ tenantId: a.tenantId });
      expect(group.memberIds).toEqual([a.userId]);
    });
  });
});
