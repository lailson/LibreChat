/* eslint jest/expect-expect: ["warn", { "assertFunctionNames": ["expect", "expectDenied", "expectOnlyA", "expectNotFoundWithoutWrite", "expectNoWrite"] }] */
// The shared setup replaces ~/config with a logger stub; these suites boot the real routes.
jest.unmock('~/config');
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.SEARCH = 'false';
process.env.USE_REDIS = 'false';

const mongoose = require('mongoose');
const { randomUUID } = require('crypto');
const { ResourceType, PrincipalType, PrincipalModel } = require('librechat-data-provider');
const { createHarness } = require('./harness');

const DENIED = [403, 404];

/**
 * A's administrator holds every system capability, so `canAccessResource`
 * skips the ACL. These targets of B must still read as absent to A: the same
 * 404 as an ID that exists nowhere, and no write anywhere (labschat#636). A
 * different status would tell A that the ID exists in another tenant.
 */
const ADMIN_NOT_FOUND = new Set([
  'patch prompt group',
  'delete prompt group',
  'patch MCP server',
  'delete MCP server',
]);

const WRITE_COMMANDS = new Set(['insert', 'update', 'delete', 'findAndModify']);

/** No Mongo write recorded for the request (see the probe for what it records). */
function expectNoWrite(response) {
  const writes = response.commands
    .filter((command) => WRITE_COMMANDS.has(command.commandName))
    .map((command) => `${command.commandName} ${command.collection}`);
  expect(writes).toEqual([]);
}

/** Not found, with no Mongo write issued by the request, in either tenant. */
function expectNotFoundWithoutWrite(response, b) {
  expect(response.status).toBe(404);
  expect(response.text).not.toContain(b.marker);
  expectNoWrite(response);
}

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
  'weekly usage': (b) => b.userId,
};

/** Denied, or a reviewed no-op status; never B's data. */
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
      'Config',
      'Token',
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
    ['weekly usage', (b) => `/api/admin/weekly-usage/${b.userId}`],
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
      if (name === 'agent ACL' && actor === harness.a) {
        // A's administrator skips the ACL by capability; B's agent is still absent in A.
        expectNotFoundWithoutWrite(response, b);
        return;
      }
      expectDenied(response, b);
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
      if (actor === harness.a && ADMIN_NOT_FOUND.has(`${method} ${name}`)) {
        expectNotFoundWithoutWrite(response, b);
      } else {
        expectDenied(response, b);
      }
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
    const stored = await harness.models.MCPServer.collection.findOne({
      tenantId: a.tenantId,
      serverName: `server-${a.tenantId}`,
    });
    expect(stored.config.title).toBe('own update');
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

  it('an update naming B conversation ID is not found and writes nothing', async () => {
    // B's conversation does not exist in A's tenant, so the rename answers 404
    // instead of upserting an empty A conversation under B's ID.
    const { a, b, call, models, inTenant } = harness;
    const response = await call(a, 'post', '/api/convos/update', {
      arg: { conversationId: b.conversationId, title: 'tampered' },
    });
    expectNotFoundWithoutWrite(response, b);
    const shadow = await inTenant(a, () =>
      models.Conversation.findOne({ conversationId: b.conversationId, user: a.userId })
        .lean()
        .exec(),
    );
    expect(shadow).toBeNull();
    // Deleting by the same ID finds nothing of A's to remove.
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
      // B's agent does not exist in A's tenant: A's administrator, who skips
      // the ACL by capability, gets 404 and no ACL row is written.
      const response = await call(actor, 'put', url, payload(a));
      if (actor === a) {
        expectNotFoundWithoutWrite(response, b);
      } else {
        expectDenied(response, b);
      }
      expectDenied(await call(actor, 'get', `/api/agents/${b.agentId}`), b);
    }
  });

  describe("A's administrator sees B's ids exactly as ids that exist nowhere", () => {
    const missingObjectId = () => String(new mongoose.Types.ObjectId());
    const sharedLinkId = async (actor) =>
      String((await harness.models.SharedLink.collection.findOne({ shareId: actor.shareId }))._id);
    let bCodeEnvironmentId;

    beforeAll(async () => {
      const id = new mongoose.Types.ObjectId();
      await mongoose.connection.collection('codeenvironments').insertOne({
        _id: id,
        tenantId: harness.b.tenantId,
        environmentId: `env-${randomUUID()}`,
        name: harness.b.marker,
        author: new mongoose.Types.ObjectId(harness.b.userId),
      });
      bCodeEnvironmentId = String(id);
    });

    /** [case, method, url for an id, body, B's id, an id that exists nowhere] */
    const cases = () => [
      [
        'patch prompt group',
        'patch',
        (id) => `/api/prompts/groups/${id}`,
        { name: 'tampered' },
        async (b) => b.resourceIds.PromptGroup,
        missingObjectId,
      ],
      [
        'delete prompt group',
        'delete',
        (id) => `/api/prompts/groups/${id}`,
        undefined,
        async (b) => b.resourceIds.PromptGroup,
        missingObjectId,
      ],
      [
        'patch MCP server',
        'patch',
        (id) => `/api/mcp/servers/${id}`,
        { config: { type: 'streamable-http', url: harness.mcpUrl, title: 'tampered' } },
        async (b) => `server-${b.tenantId}`,
        () => `server-missing-${randomUUID()}`,
      ],
      [
        'delete MCP server',
        'delete',
        (id) => `/api/mcp/servers/${id}`,
        undefined,
        async (b) => `server-${b.tenantId}`,
        () => `server-missing-${randomUUID()}`,
      ],
      [
        'agent ACL grant',
        'put',
        (id) => `/api/permissions/agent/${id}`,
        { updated: [{ type: 'user', id: harness.a.userId, accessRoleId: 'agent_owner' }] },
        async (b) => b.resourceIds.Agent,
        missingObjectId,
      ],
      [
        'shared link made public',
        'put',
        (id) => `/api/permissions/${ResourceType.SHARED_LINK}/${id}`,
        { public: true, publicAccessRoleId: 'sharedLink_viewer' },
        sharedLinkId,
        missingObjectId,
      ],
      [
        'code environment grant',
        'put',
        (id) => `/api/permissions/${ResourceType.CODE_ENVIRONMENT}/${id}`,
        { public: true, publicAccessRoleId: 'codeEnvironment_viewer' },
        async () => bCodeEnvironmentId,
        missingObjectId,
      ],
      [
        'conversation rename',
        'post',
        () => '/api/convos/update',
        undefined,
        async (b) => b.conversationId,
        () => randomUUID(),
      ],
    ];

    const CASE_NAMES = [
      'patch prompt group',
      'delete prompt group',
      'patch MCP server',
      'delete MCP server',
      'agent ACL grant',
      'shared link made public',
      'code environment grant',
      'conversation rename',
    ];

    it.each(CASE_NAMES)('%s: same 404 and body, no write', async (name) => {
      const { a, b, call } = harness;
      const [, method, url, body, bId, missingId] = cases().find(([n]) => n === name);
      const send = async (id) => {
        const payload =
          name === 'conversation rename'
            ? { arg: { conversationId: id, title: 'tampered' } }
            : body;
        return call(a, method, url(id), payload);
      };
      const forB = await send(await bId(b));
      const forNothing = await send(missingId());
      expectNotFoundWithoutWrite(forB, b);
      expectNotFoundWithoutWrite(forNothing, b);
      expect(forB.body).toEqual(forNothing.body);
    });

    it('refuses a rename whose body names A own id and B id', async () => {
      const { a, b, call, models, inTenant } = harness;
      const response = await call(a, 'post', '/api/convos/update', {
        conversationId: a.conversationId,
        arg: { conversationId: b.conversationId, title: 'tampered' },
      });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe('CONVERSATION_ID_MISMATCH');
      expectNoWrite(response);
      const shadow = await inTenant(a, () =>
        models.Conversation.findOne({ conversationId: b.conversationId }).lean().exec(),
      );
      expect(shadow).toBeNull();
    });

    it('does not resurrect a deleted conversation through a cached access grant', async () => {
      const { a, call, models, inTenant } = harness;
      const conversationId = randomUUID();
      await models.Conversation.collection.insertOne({
        tenantId: a.tenantId,
        conversationId,
        user: a.userId,
        title: a.marker,
        endpoint: 'openAI',
        messages: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const first = await call(a, 'post', '/api/convos/update', {
        arg: { conversationId, title: a.marker },
      });
      expect(first.status).toBe(201);
      // Gone while the access grant for it is still cached.
      await models.Conversation.collection.deleteOne({ tenantId: a.tenantId, conversationId });
      const second = await call(a, 'post', '/api/convos/update', {
        arg: { conversationId, title: 'again' },
      });
      expect(second.status).toBe(404);
      // The stale grant still lets the save run: one findAndModify that finds
      // nothing. It must stay pinned to this conversation, A's user and A's
      // tenant, so it can change nothing else; the read below proves it created nothing.
      const writes = second.commands.filter((command) => WRITE_COMMANDS.has(command.commandName));
      expect(
        writes.map(({ commandName, collection, tenantId, predicate }) => ({
          commandName,
          collection,
          tenantId,
          filter: JSON.parse(predicate)[0],
        })),
      ).toEqual([
        {
          commandName: 'findAndModify',
          collection: 'conversations',
          tenantId: a.tenantId,
          filter: { conversationId, user: a.userId, tenantId: a.tenantId },
        },
      ]);
      const resurrected = await inTenant(a, () =>
        models.Conversation.findOne({ conversationId }).lean().exec(),
      );
      expect(resurrected).toBeNull();
    });

    it("serves A's admin a server defined only in librechat.yaml, and B's DB server as absent", async () => {
      const { a, b, call } = harness;
      const own = await call(a, 'get', `/api/mcp/servers/${harness.yamlMcpServer}`);
      expect(own.status).toBe(200);
      const forB = await call(a, 'get', `/api/mcp/servers/server-${b.tenantId}`);
      const forNothing = await call(a, 'get', `/api/mcp/servers/server-missing-${randomUUID()}`);
      expectNotFoundWithoutWrite(forB, b);
      expectNotFoundWithoutWrite(forNothing, b);
      expect(forB.body).toEqual(forNothing.body);
    });

    it("serves each tenant its own config-override server, and A B's as a missing name", async () => {
      const { a, b, call } = harness;
      // Positive controls; B's read also warms whatever its lookups cache.
      for (const actor of [b, a]) {
        const own = await call(actor, 'get', `/api/mcp/servers/${actor.configServer}`);
        expect(own.status).toBe(200);
        // The body carries the config, not the name: 'config' says where it came from.
        expect(own.body.source).toBe('config');
      }
      const forB = await call(a, 'get', `/api/mcp/servers/${b.configServer}`);
      const forNothing = await call(a, 'get', `/api/mcp/servers/config-only-${randomUUID()}`);
      expectNotFoundWithoutWrite(forB, b);
      expectNotFoundWithoutWrite(forNothing, b);
      expect(forB.body).toEqual(forNothing.body);
      expect(forB.text).not.toContain(b.configServer);
    });

    describe('the same routes still change what A owns (positive controls)', () => {
      const oid = (id) => new mongoose.Types.ObjectId(id);

      /** An A resource the test may change or delete, seeded the way the harness seeds them. */
      const seedOwn = async (collection, resourceType, data) => {
        const { a, models } = harness;
        const id = new mongoose.Types.ObjectId();
        await mongoose.connection
          .collection(collection)
          .insertOne({ _id: id, tenantId: a.tenantId, ...data });
        await models.AclEntry.collection.insertOne({
          tenantId: a.tenantId,
          resourceType,
          resourceId: id,
          principalType: PrincipalType.USER,
          principalModel: PrincipalModel.USER,
          principalId: oid(a.userId),
          permBits: 31,
        });
        return String(id);
      };

      /** The plain member's grant on an A resource, read back from the ACL. */
      const plainGrant = (resourceType, id) =>
        harness.models.AclEntry.collection.findOne({
          tenantId: harness.a.tenantId,
          resourceType,
          resourceId: oid(id),
          principalId: oid(harness.plain.userId),
        });

      it('renames an A prompt group', async () => {
        const { a, call, models } = harness;
        const id = await seedOwn('promptgroups', ResourceType.PROMPTGROUP, {
          name: 'before',
          author: oid(a.userId),
        });
        const name = `renamed-${randomUUID()}`;
        const response = await call(a, 'patch', `/api/prompts/groups/${id}`, { name });
        expect(response.status).toBe(200);
        expect((await models.PromptGroup.collection.findOne({ _id: oid(id) })).name).toBe(name);
      });

      it('deletes an A prompt group', async () => {
        const { a, call, models } = harness;
        const id = await seedOwn('promptgroups', ResourceType.PROMPTGROUP, {
          name: `disposable-${randomUUID()}`,
          author: oid(a.userId),
        });
        const response = await call(a, 'delete', `/api/prompts/groups/${id}`);
        expect(response.status).toBe(200);
        expect(await models.PromptGroup.collection.findOne({ _id: oid(id) })).toBeNull();
      });

      it('deletes an A MCP server', async () => {
        const { a, call, models } = harness;
        const serverName = `disposable-${randomUUID()}`;
        await seedOwn('mcpservers', ResourceType.MCPSERVER, {
          serverName,
          title: serverName,
          author: oid(a.userId),
          config: { type: 'streamable-http', url: 'https://example.invalid/mcp' },
        });
        const response = await call(a, 'delete', `/api/mcp/servers/${serverName}`);
        expect(response.status).toBe(200);
        expect(await models.MCPServer.collection.findOne({ serverName })).toBeNull();
      });

      it.each([
        [
          'agent',
          ResourceType.AGENT,
          'agents',
          (a) => ({
            id: `agent_${randomUUID()}`,
            name: 'disposable',
            provider: 'openAI',
            model: 'test-model',
            author: oid(a.userId),
            versions: [],
          }),
          'agent_viewer',
        ],
        [
          'shared link',
          ResourceType.SHARED_LINK,
          'sharedlinks',
          (a) => ({
            shareId: randomUUID(),
            conversationId: a.conversationId,
            user: a.userId,
            title: 'disposable',
            messages: [],
          }),
          'sharedLink_viewer',
        ],
        [
          'code environment',
          ResourceType.CODE_ENVIRONMENT,
          'codeenvironments',
          (a) => ({
            environmentId: `env-${randomUUID()}`,
            name: 'disposable',
            author: oid(a.userId),
          }),
          'codeEnvironment_viewer',
        ],
      ])(
        'grants an A %s to the plain member, and the ACL keeps it',
        async (_name, resourceType, collection, data, accessRoleId) => {
          const { a, call, plain } = harness;
          const id = await seedOwn(collection, resourceType, data(a));
          expect(await plainGrant(resourceType, id)).toBeNull();
          const response = await call(a, 'put', `/api/permissions/${resourceType}/${id}`, {
            updated: [{ type: 'user', id: plain.userId, accessRoleId }],
          });
          expect(response.status).toBe(200);
          const grant = await plainGrant(resourceType, id);
          expect(grant).not.toBeNull();
          expect(grant.permBits).toBeGreaterThan(0);
        },
      );

      it('renames an A conversation', async () => {
        const { a, call, models } = harness;
        const conversationId = randomUUID();
        await models.Conversation.collection.insertOne({
          tenantId: a.tenantId,
          conversationId,
          user: a.userId,
          title: 'before',
          endpoint: 'openAI',
          messages: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        const title = `renamed-${randomUUID()}`;
        const response = await call(a, 'post', '/api/convos/update', {
          arg: { conversationId, title },
        });
        expect(response.status).toBe(201);
        const stored = await models.Conversation.collection.findOne({ conversationId });
        expect(stored.title).toBe(title);
      });
    });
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
