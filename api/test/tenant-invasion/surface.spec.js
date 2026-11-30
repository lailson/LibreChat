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

  describe.each([
    ['agents', () => '/api/agents', 'agents'],
    ['prompt groups', () => '/api/prompts/groups?pageSize=50', 'promptgroups'],
    ['skills', () => '/api/skills', 'skills'],
    ['MCP servers', () => '/api/mcp/servers', 'mcpservers', (a) => `server-${a.tenantId}`],
    ['memories', () => '/api/memories', 'memoryentries'],
    ['schedules', () => '/api/schedules', 'schedules'],
    ['roles', () => '/api/admin/roles', 'roles'],
    ['users', () => '/api/admin/users', 'users'],
    ['user search', () => '/api/admin/users/search?q=same', 'users'],
    ['groups', () => '/api/admin/groups', 'groups'],
    ['principal search', () => '/api/permissions/search-principals?q=same', 'users'],
  ])('listing %s', (_name, url, touches, ownEvidence) => {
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
      const { a, b, call } = harness;
      const url = `/api/admin/grants/role/${b.role}/${SystemCapabilities.READ_USAGE}`;
      // The snapshot check inside call() is the assertion: B's grants are unchanged.
      expectDenied(await call(a, 'delete', url), b, [200]);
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
