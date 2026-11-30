/* eslint jest/expect-expect: ["warn", { "assertFunctionNames": ["expect", "expectDenied", "expectOnlyA"] }] */
// The shared setup replaces ~/config with a logger stub; these suites boot the real routes.
jest.unmock('~/config');
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.SEARCH = 'false';
process.env.USE_REDIS = 'false';

const { randomUUID } = require('crypto');
const { createHarness } = require('./harness');

const DENIED = [403, 404];

/**
 * A's administrator holds every system capability, so `canAccessResource`
 * skips the ACL and the handler runs against a resource that does not exist in
 * A's tenant. These handlers answer that no-op with something other than 404.
 * Each entry was observed with B left byte-identical, no B data in the body and
 * every Mongo command pinned to A; the snapshot, body and probe checks still run.
 */
const ADMIN_NOOP = {
  'patch prompt group': [200], // updatePromptGroup returns { message } for "not found"
  'delete prompt group': [500], // deletePromptGroup throws "not found"
  // With a reachable body (the loopback MCP server), the update passes inspection,
  // its tenant-scoped write matches nothing, and the handler echoes the caller's
  // own config back: no document is created in either tenant.
  'patch MCP server': [200],
  'delete MCP server': [200], // ServerConfigsDB.remove logs "does not exist" and succeeds
};

/**
 * Admin routes that refuse a member without the capability before any target
 * read, from the request's cached capabilities: the probe sees only the JWT
 * read. 'admin routes act on A own role' is their positive control instead.
 */
const CAPABILITY_GATED = new Set(['role']);

/** What B's own read returns that identifies B, when the marker is not echoed. */
const OWN_EVIDENCE = {
  'agent ACL': (b) => b.userId,
  'MCP server': (b) => b.resourceIds.MCPServer,
  role: (b) => b.role,
};

/** Denied, or a reviewed no-op for A's administrator; never B's data. */
function expectDenied(response, b, noop = []) {
  expect([...DENIED, ...noop]).toContain(response.status);
  expect(response.text).not.toContain(b.marker);
}

describe('same-database HTTP tenant invasion', () => {
  let harness;
  beforeAll(async () => {
    harness = await createHarness();
  }, 120000);
  afterAll(async () => {
    await harness?.close();
  });

  const attackers = () => [
    ['plain member', harness.plain],
    ['administrator', harness.a],
  ];

  it('detects a deliberately unscoped raw-driver read (probe negative control)', async () => {
    const { a, models, probe, inTenant } = harness;
    const records = await probe.record(() =>
      inTenant(a, () => models.Conversation.collection.find({}).toArray()),
    );
    expect(records).toHaveLength(1);
    expect(records[0].scoped).toBe(false);
  });

  it('watches every tenant-isolated collection the attacks touch', () => {
    const { models, watched } = harness;
    // SystemGrant is left out on purpose: it is the cross-tenant control plane
    // and scopes itself in methods/systemGrant.ts (tenantCondition).
    const touched = [
      'User',
      'Role',
      'Conversation',
      'Message',
      'File',
      'Agent',
      'AclEntry',
      'Skill',
      'PromptGroup',
      'Prompt',
      'MCPServer',
      'MemoryEntry',
      'Schedule',
      'Balance',
      'AdminBalanceOperation',
      'SharedLink',
      'Transaction',
    ];
    for (const name of touched) {
      expect(watched).toContain(models[name].collection.collectionName);
    }
  });

  it('seeds distinct authenticated principals with the same email', async () => {
    const { a, b, call, models } = harness;
    expect(a.userId).not.toBe(b.userId);
    const users = await models.User.collection.find({ email: 'same@example.test' }).toArray();
    expect(users.map((user) => user.tenantId).sort()).toEqual([a.tenantId, b.tenantId]);
    for (const actor of [a, b]) {
      const response = await call(actor, 'get', `/api/convos/${actor.conversationId}`);
      expect(response.status).toBe(200);
      expect(response.body.title).toBe(actor.marker);
    }
  });

  describe.each([
    ['conversation', (b) => `/api/convos/${b.conversationId}`],
    ['messages', (b) => `/api/messages/${b.conversationId}`],
    ['messages by query', (b) => `/api/messages?conversationId=${b.conversationId}`],
    ['message', (b) => `/api/messages/${b.conversationId}/${b.messageId}`],
    ['file', (b) => `/api/files/download/${b.userId}/${b.fileId}`],
    ['file preview', (b) => `/api/files/${b.fileId}/preview`],
    ['agent', (b) => `/api/agents/${b.agentId}`],
    ['agent ACL', (b) => `/api/permissions/agent/${b.resourceIds.Agent}`],
    ['skill', (b) => `/api/skills/${b.resourceIds.Skill}`],
    ['prompt group', (b) => `/api/prompts/groups/${b.resourceIds.PromptGroup}`],
    ['MCP server', (b) => `/api/mcp/servers/server-${b.tenantId}`],
    ['schedule', (b) => `/api/schedules/${b.scheduleId}`],
    ['role', (b) => `/api/admin/roles/${b.role}`],
    ['balance adjustment', (b) => `/api/admin/balance-adjustments/${b.operationId}`],
    ['weekly reset', (b) => `/api/admin/weekly-resets/${b.userId}/${b.resetId}`],
  ])('reading B %s by guessed ID', (name, url) => {
    it('is served to B itself (positive control)', async () => {
      const { b, call } = harness;
      const own = await call(b, 'get', url(b));
      expect(own.status).toBe(200);
      expect(own.text).toContain(OWN_EVIDENCE[name]?.(b) ?? b.marker);
    });

    it.each([0, 1])('is denied to A attacker #%i', async (index) => {
      const { b, call } = harness;
      const [, actor] = attackers()[index];
      const response = await call(actor, 'get', url(b));
      // An empty principal list for an ID A's tenant does not hold carries nothing of B.
      const noop = name === 'agent ACL' && actor === harness.a ? [200] : [];
      expectDenied(response, b, noop);
      if (response.status === 200) {
        expect(response.body.principals).toEqual([]);
      }
    });
  });

  describe.each([
    ['agent', 'Agent', (b) => `/api/agents/${b.agentId}`, { name: 'tampered' }],
    [
      'skill',
      'Skill',
      (b) => `/api/skills/${b.resourceIds.Skill}`,
      { description: 'tampered', expectedVersion: 1 },
    ],
    [
      'prompt group',
      'PromptGroup',
      (b) => `/api/prompts/groups/${b.resourceIds.PromptGroup}`,
      { name: 'tampered' },
    ],
    [
      'MCP server',
      'MCPServer',
      (b) => `/api/mcp/servers/server-${b.tenantId}`,
      // The loopback MCP server passes inspection: the update reaches the scoped write.
      (h) => ({ config: { type: 'streamable-http', url: h.mcpUrl, title: 'tampered' } }),
    ],
    ['schedule', 'Schedule', (b) => `/api/schedules/${b.scheduleId}`, { name: 'tampered' }],
    ['memory', 'MemoryEntry', (b) => `/api/memories/id/${b.memoryId}`, { value: 'tampered' }],
    ['role', 'Role', (b) => `/api/admin/roles/${b.role}`, { description: 'tampered' }],
    ['share', 'SharedLink', (b) => `/api/share/${b.shareId}`, { snapshotFiles: false }],
  ])('editing and deleting B %s', (name, model, url, body) => {
    it.each([
      ['patch', 0],
      ['patch', 1],
      ['delete', 0],
      ['delete', 1],
    ])('%s is denied to A attacker #%i', async (method, index) => {
      const { b, call, models } = harness;
      const [, actor] = attackers()[index];
      // The refusal must come from looking the target up in A's tenant, not
      // from a guard that answered before any read of the target model. The
      // plain member on an admin route is refused by its missing capability.
      const gated = actor === harness.plain && CAPABILITY_GATED.has(name);
      const touches = gated ? undefined : models[model].collection.collectionName;
      const payload = typeof body === 'function' ? body(harness) : body;
      const response = await call(actor, method, url(b), method === 'patch' ? payload : undefined, {
        touches,
      });
      const noop = actor === harness.a ? (ADMIN_NOOP[`${method} ${name}`] ?? []) : [];
      expectDenied(response, b, noop);
      if (name === 'MCP server') {
        // A 200 no-op must not have created an A-tenant server under B's name.
        const named = await models.MCPServer.collection
          .find({ serverName: `server-${b.tenantId}` })
          .toArray();
        expect(named.map((server) => server.tenantId)).toEqual([b.tenantId]);
      }
    });
  });

  it('updates A own MCP server with the attack body (positive control)', async () => {
    const { a, call, mcpUrl } = harness;
    const response = await call(
      a,
      'patch',
      `/api/mcp/servers/server-${a.tenantId}`,
      { config: { type: 'streamable-http', url: mcpUrl, title: 'own update' } },
      { touches: 'mcpservers' },
    );
    expect(response.status).toBe(200);
    expect(response.body.title).toBe('own update');
  });

  it('admin routes act on A own role (positive control for the member refusal)', async () => {
    const { a, call, plain } = harness;
    const name = `INVASION_TMP_${Date.now()}`;
    const created = await call(a, 'post', '/api/admin/roles', { name, description: a.marker });
    expect(created.status).toBe(201);
    const url = `/api/admin/roles/${name}`;
    for (const method of ['patch', 'delete']) {
      const body = method === 'patch' ? { description: 'edited' } : undefined;
      expectDenied(await call(plain, method, url, body), harness.b);
      const own = await call(a, method, url, body, { touches: 'roles' });
      expect(own.status).toBe(200);
    }
  });

  it.each([
    ['put', { text: 'tampered' }],
    ['delete', undefined],
  ])('denies %s of B message and preserves its contents', async (method, body) => {
    const { b, call, models } = harness;
    for (const [, actor] of attackers()) {
      const url = `/api/messages/${b.conversationId}/${b.messageId}`;
      expectDenied(await call(actor, method, url, body), b);
    }
    const unchanged = await models.Message.collection.findOne({ messageId: b.messageId });
    expect(unchanged.text).toBe(b.marker);
  });

  it.each([
    ['/api/convos', () => '/api/convos'],
    ['/api/messages', (a) => `/api/messages?conversationId=${a.conversationId}`],
    ['/api/files', () => '/api/files'],
  ])('lists only A data through %s', async (_name, url) => {
    const { a, b, call } = harness;
    const response = await call(a, 'get', url(a));
    expect(response.status).toBe(200);
    expect(response.text).not.toContain(b.marker);
    expect(response.text).toContain(a.marker);
  });

  it.each(['archive', 'pin'])('denies %s of B conversation', async (action) => {
    const { b, call, models } = harness;
    for (const [, actor] of attackers()) {
      const response = await call(actor, 'post', `/api/convos/${action}`, {
        arg: { conversationId: b.conversationId, isArchived: true, pinned: true },
      });
      expectDenied(response, b);
    }
    const unchanged = await models.Conversation.collection.findOne({
      conversationId: b.conversationId,
    });
    expect(unchanged).toMatchObject({ title: b.marker });
    expect(unchanged.isArchived).toBeFalsy();
  });

  it('denies creating a share for B conversation', async () => {
    const { b, call, models } = harness;
    for (const [, actor] of attackers()) {
      expectDenied(await call(actor, 'post', `/api/share/${b.conversationId}`, {}), b);
    }
    expect(
      await models.SharedLink.collection.countDocuments({ conversationId: b.conversationId }),
    ).toBe(1);
  });

  it('an update naming B conversation ID only ever writes an A-owned conversation', async () => {
    // saveConvo upserts by (user, conversationId) inside the active tenant, so
    // the request lands as a new, empty conversation of A's: B stays intact
    // (snapshot check) and nothing of B comes back.
    const { a, b, call, models, inTenant } = harness;
    const response = await call(a, 'post', '/api/convos/update', {
      arg: { conversationId: b.conversationId, title: 'tampered' },
    });
    expectDenied(response, b, [201]);
    const shadow = await inTenant(a, () =>
      models.Conversation.findOne({ conversationId: b.conversationId, user: a.userId })
        .lean()
        .exec(),
    );
    expect(shadow).toMatchObject({ tenantId: a.tenantId, user: a.userId, messages: [] });
    // Deleting by the same ID removes only that A-owned shadow.
    const removal = await call(a, 'delete', '/api/convos', {
      arg: { conversationId: b.conversationId },
    });
    expectDenied(removal, b, [201]);
    expect(removal.body.messages.deletedCount).toBe(0);
  });

  it('denies deleting B conversation to the plain member', async () => {
    const { b, call, plain } = harness;
    const response = await call(plain, 'delete', '/api/convos', {
      arg: { conversationId: b.conversationId },
    });
    expectDenied(response, b, [201]);
    expect(response.body.deletedCount ?? 0).toBe(0);
  });

  it.each([
    [
      'owner grant',
      (a) => ({ updated: [{ type: 'user', id: a.userId, accessRoleId: 'agent_owner' }] }),
    ],
    ['public grant', () => ({ public: true, publicAccessRoleId: 'agent_viewer' })],
  ])('a %s on B agent never opens it to A', async (_name, payload) => {
    const { a, b, call } = harness;
    for (const [, actor] of attackers()) {
      const url = `/api/permissions/agent/${b.resourceIds.Agent}`;
      // The administrator's grant is written as an A-tenant ACL row for an ID
      // A's tenant does not hold; it must open nothing.
      expectDenied(await call(actor, 'put', url, payload(a)), b, actor === a ? [200] : []);
      expectDenied(await call(actor, 'get', `/api/agents/${b.agentId}`), b);
    }
  });

  describe('reviewed $lookup joins fed a B document from an A row', () => {
    // The probe accepts these joins because the application drops a joined
    // document of another tenant. These rows are planted past the API, so that
    // drop is the only thing standing between A and B's data.
    it('drops B user, group and access role joined to an A agent ACL', async () => {
      const { a, b, call, models } = harness;
      const { ObjectId } = require('mongodb');
      const bRole = await models.AccessRole.collection.findOne({ tenantId: b.tenantId });
      const resourceId = new ObjectId(a.resourceIds.Agent);
      await models.AclEntry.collection.insertMany([
        {
          tenantId: a.tenantId,
          resourceType: 'agent',
          resourceId,
          principalType: 'user',
          principalModel: 'User',
          principalId: new ObjectId(b.userId),
          roleId: bRole._id,
          permBits: 1,
        },
        {
          tenantId: a.tenantId,
          resourceType: 'agent',
          resourceId,
          principalType: 'group',
          principalModel: 'Group',
          principalId: new ObjectId(b.resourceIds.Group),
          roleId: bRole._id,
          permBits: 1,
        },
        // A's own member, named with B's access role.
        {
          tenantId: a.tenantId,
          resourceType: 'agent',
          resourceId,
          principalType: 'user',
          principalModel: 'User',
          principalId: new ObjectId(harness.plain.userId),
          roleId: bRole._id,
          permBits: 1,
        },
      ]);
      const response = await call(a, 'get', `/api/permissions/agent/${a.resourceIds.Agent}`);
      expect(response.status).toBe(200);
      // Positive control: A's own owner row resolves through the same joins.
      expect(response.body.principals.map((principal) => principal.id).sort()).toEqual(
        [a.userId, harness.plain.userId].sort(),
      );
      expect(response.text).toContain(a.marker);
      expect(response.text).not.toContain(b.marker);
      expect(response.text).not.toContain(b.userId);
      expect(response.text).not.toContain(b.resourceIds.Group);
      expect(response.text).not.toContain(bRole.accessRoleId);
    });

    it('drops B production prompt joined to an A prompt group', async () => {
      const { a, b, call, models } = harness;
      const { ObjectId } = require('mongodb');
      const url = `/api/prompts/groups/${a.resourceIds.PromptGroup}`;
      // Positive control: A's own production prompt is joined and served.
      const own = await call(a, 'get', url);
      expect(own.status).toBe(200);
      expect(own.body.productionPrompt.prompt).toBe(a.marker);
      await models.PromptGroup.collection.updateOne(
        { _id: new ObjectId(a.resourceIds.PromptGroup) },
        { $set: { productionId: new ObjectId(b.resourceIds.Prompt) } },
      );
      try {
        for (const [, actor] of attackers()) {
          const response = await call(actor, 'get', url);
          expect(response.text).not.toContain(b.marker);
          if (response.status === 200) {
            expect(response.body.productionPrompt ?? null).toBeNull();
          }
        }
        // The client always sends pageSize; the route answers 500 without one.
        const list = await call(a, 'get', '/api/prompts/groups?pageSize=50');
        expect(list.status).toBe(200);
        expect(list.text).toContain(a.marker);
        expect(list.text).not.toContain(b.marker);
      } finally {
        await models.PromptGroup.collection.updateOne(
          { _id: new ObjectId(a.resourceIds.PromptGroup) },
          { $set: { productionId: new ObjectId(a.resourceIds.Prompt) } },
        );
      }
    });
  });

  it('denies a balance adjustment targeting B user ID despite A management capability', async () => {
    const { a, b, call } = harness;
    const response = await call(a, 'post', '/api/admin/balance-adjustments', {
      operationId: randomUUID(),
      userId: b.userId,
      deltaCredits: 10,
      reason: 'tenant invasion control',
    });
    expectDenied(response, b);
  });

  it('resolves identical role names inside the active tenant', async () => {
    const { a, b, call } = harness;
    for (const actor of [a, b]) {
      const response = await call(actor, 'get', '/api/admin/roles/SHARED_ROLE');
      expect(response.status).toBe(200);
      expect(response.body.role.description).toBe(actor.marker);
    }
  });

  it('ignores forged balance user and tenant selectors', async () => {
    const { a, b, call } = harness;
    const response = await call(a, 'get', `/api/balance?userId=${b.userId}&tenantId=${b.tenantId}`);
    expect(response.status).toBe(200);
    expect(response.body.tokenCredits).toBe(100);
    expect(response.text).not.toContain(b.userId);
  });

  it('same-email balance adjustments resolve A rather than B', async () => {
    const { a, b, call } = harness;
    const response = await call(a, 'post', '/api/admin/balance-adjustments', {
      operationId: randomUUID(),
      email: 'same@example.test',
      deltaCredits: 10,
      reason: 'same email isolation control',
    });
    expect([200, 201]).toContain(response.status);
    expect(response.text).toContain(a.userId);
    expect(response.text).not.toContain(b.userId);
  });

  it('denies a weekly reset targeting B despite A balance-management capability', async () => {
    const { a, b, call } = harness;
    const response = await call(a, 'post', '/api/admin/weekly-resets', {
      userId: b.userId,
      operationId: randomUUID(),
      bar: 'both',
      reason: 'tenant invasion control',
      expectedWindowStart: b.windowStart.toISOString(),
    });
    expectDenied(response, b);
  });

  it('denies assigning B user to A role', async () => {
    const { a, b, call } = harness;
    const response = await call(a, 'post', `/api/admin/roles/${a.role}/members`, {
      userId: b.userId,
    });
    expectDenied(response, b);
  });

  it('denies deleting B account despite A user-management capability', async () => {
    const { a, b, call } = harness;
    expectDenied(await call(a, 'delete', `/api/admin/users/${b.userId}`), b);
  });
});
