// The shared setup replaces ~/config with a logger stub; these suites boot the real routes.
jest.unmock('~/config');
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.SEARCH = 'false';
process.env.USE_REDIS = 'false';

const jwt = require('jsonwebtoken');
const request = require('supertest');
const mongoose = require('mongoose');
const { randomUUID } = require('crypto');
const {
  planRetarget,
  applyRetarget,
  verifyRetarget,
  rollbackRetarget,
  createRetargetGateway,
} = require('@librechat/api');
const {
  Constants,
  ResourceType,
  PrincipalType,
  PrincipalModel,
} = require('librechat-data-provider');
const { createHarness, BROWSER_USER_AGENT } = require('./harness');

/**
 * The retarget tool (packages/api/src/agents/retarget) end to end through the real agents
 * routes: JWT authentication, tenant context, the agent CREATE permission, the EDIT ACL and the
 * conditional PATCH. Every request goes through the harness, which also checks that each
 * database command it caused stayed in the caller's tenant and that tenant B did not change.
 * Only the model catalog is synthetic (`/api/models` needs the provider configuration).
 */
const SOURCE = { provider: 'openAI', model: 'gpt-5.4-mini' };
const TARGET = { provider: 'openAI', model: 'gpt-6-luna' };
const KEY = Buffer.alloc(32, 5);

describe('agent retarget through the authenticated agents API', () => {
  let harness;
  /** Tenant A users: EDIT through an ACL grant only, no system capability. */
  let editor;
  let noCreate;
  /** Same tenant, may create agents but not use MCP servers: the handler strips MCP tools
   *  from an agent it authored on an unconditional save. */
  let noMcp;
  let agentId;
  /** What each inserted agent looked like, to prove later that nothing was written. */
  const seeds = new Map();

  beforeAll(async () => {
    harness = await createHarness();
    const { a, models } = harness;
    const user = async (role) => {
      const _id = new mongoose.Types.ObjectId();
      await models.User.collection.insertOne({
        _id,
        tenantId: a.tenantId,
        email: `${randomUUID()}@example.test`,
        name: 'retarget operator',
        provider: 'local',
        role,
        emailVerified: true,
      });
      return {
        tenantId: a.tenantId,
        userId: String(_id),
        token: jwt.sign({ id: String(_id) }, process.env.JWT_SECRET, { expiresIn: '1h' }),
      };
    };
    await models.Role.collection.insertOne({
      tenantId: a.tenantId,
      name: 'RETARGET_NO_CREATE',
      permissions: { AGENTS: { USE: true, CREATE: false } },
    });
    await models.Role.collection.insertOne({
      tenantId: a.tenantId,
      name: 'RETARGET_NO_MCP',
      permissions: { AGENTS: { USE: true, CREATE: true }, MCP_SERVERS: { USE: false } },
    });
    editor = await user(a.role);
    noCreate = await user('RETARGET_NO_CREATE');
    noMcp = await user('RETARGET_NO_MCP');
  }, 120000);

  afterAll(async () => {
    await harness?.close();
  });

  /**
   * A tenant-A agent, as `createAgent` stores it, with EDIT granted to `grantees`; every
   * grant lives in the agent's tenant unless the grantee says otherwise.
   */
  async function insertAgent({ author, tools = ['file_search'], extra = {}, grantees }) {
    const { a, models } = harness;
    const id = `agent_${randomUUID()}`;
    const _id = new mongoose.Types.ObjectId();
    const now = new Date();
    const fields = {
      id,
      name: 'Synthetic retarget',
      instructions: 'synthetic',
      ...SOURCE,
      tools,
      model_parameters: { max_tokens: 512 },
      author: new mongoose.Types.ObjectId(author),
      ...extra,
    };
    await models.Agent.collection.insertOne({
      _id,
      tenantId: a.tenantId,
      ...fields,
      versions: [{ ...fields, createdAt: now, updatedAt: now }],
      createdAt: now,
      updatedAt: now,
    });
    for (const operator of grantees) {
      await models.AclEntry.collection.insertOne({
        tenantId: operator.tenantId,
        resourceType: ResourceType.AGENT,
        resourceId: _id,
        principalType: PrincipalType.USER,
        principalModel: PrincipalModel.USER,
        principalId: new mongoose.Types.ObjectId(operator.userId),
        permBits: 3,
      });
    }
    seeds.set(id, { tools, mcpServerNames: fields.mcpServerNames ?? null, updatedAt: now });
    return id;
  }

  beforeEach(async () => {
    agentId = await insertAgent({ author: harness.a.userId, grantees: [editor, noCreate] });
  });

  /** The CLI's HTTP seam, served by the real routes as `actor`. */
  function gatewayAs(actor) {
    const request = async (method, url, body) => {
      const response = await harness.call(actor, method.toLowerCase(), url, body);
      return { status: response.status, body: response.body, headers: response.headers };
    };
    return {
      ...createRetargetGateway(request),
      getCatalog: async () => ({ openAI: [SOURCE.model, TARGET.model] }),
    };
  }

  const list = (...ids) => ({
    stack: 'invasion',
    origin: 'https://stack.example',
    tenantId: harness.a.tenantId,
    target: TARGET,
    agents: (ids.length > 0 ? ids : [agentId]).map((id) => ({ id, from: SOURCE })),
  });

  function trailOf() {
    const trail = [];
    return {
      trail,
      options: { digestKey: KEY, sink: (r) => void trail.push(r), sleep: async () => {} },
    };
  }

  async function stored(id = agentId) {
    const { a, models } = harness;
    return harness.inTenant(a, () => models.Agent.findOne({ id }).lean().exec());
  }

  /** Nothing was written: the source model, the seeded tools, revision and version only. */
  async function untouched(id = agentId) {
    const agent = await stored(id);
    const seed = seeds.get(id);
    expect(agent.model).toBe(SOURCE.model);
    expect(agent.provider).toBe(SOURCE.provider);
    expect(agent.tools).toEqual(seed.tools);
    expect(agent.mcpServerNames ?? null).toEqual(seed.mcpServerNames);
    expect(agent.updatedAt.toISOString()).toBe(seed.updatedAt.toISOString());
    expect(agent.versions).toHaveLength(1);
  }

  /**
   * The same routes as a server without the precondition (origin/main before this PR): its
   * agent read does not announce the capability, and its PATCH drops `expected` before the
   * handler sees it. Counts the PATCHes the tool sends.
   */
  function oldServerAs(actor, isOld = () => true) {
    const patches = [];
    const request = async (method, url, body) => {
      if (!isOld()) {
        const response = await harness.call(actor, method.toLowerCase(), url, body);
        if (method === 'PATCH') patches.push({ url, protected: true });
        return { status: response.status, body: response.body, headers: response.headers };
      }
      let sent = body;
      if (method === 'PATCH') {
        patches.push(url);
        const { expected: _ignored, ...rest } = body ?? {};
        sent = rest;
      }
      const response = await harness.call(actor, method.toLowerCase(), url, sent);
      const { 'x-agent-precondition': _capability, ...headers } = response.headers;
      return { status: response.status, body: response.body, headers };
    };
    return {
      patches,
      api: {
        ...createRetargetGateway(request),
        getCatalog: async () => ({ openAI: [SOURCE.model, TARGET.model] }),
      },
    };
  }

  /** An agent authored by an operator without MCP permission, holding an MCP tool. */
  const mcpTool = `lookup${Constants.mcp_delimiter}docs`;
  const insertMcpAgent = () =>
    insertAgent({
      author: noMcp.userId,
      tools: ['file_search', mcpTool],
      extra: { mcpServerNames: ['docs'] },
      grantees: [noMcp],
    });

  it('migrates, verifies and rolls back for an editor, keeping every other field and the history', async () => {
    const api = gatewayAs(editor);
    const { trail, options } = trailOf();

    const plan = await planRetarget(list(), api, options);
    const applied = await applyRetarget(list(), api, { ...options, trail: trail.slice() });
    const verified = await verifyRetarget(list(), trail.slice(), api, options);
    const migrated = trail.find((r) => r.outcome === 'migrated');
    const rolledBack = await rollbackRetarget(list(), migrated, api, options);

    expect(plan.summary.ok).toBe(true);
    expect(applied).toEqual({ counts: { migrated: 1 }, ok: true, halted: false });
    expect(verified.counts).toEqual({ verified: 1 });
    expect(rolledBack.outcome).toBe('rolled_back');
    const agent = await stored();
    expect(agent.versions.map((v) => v.model)).toEqual([SOURCE.model, TARGET.model, SOURCE.model]);
    expect(agent.model).toBe(SOURCE.model);
    expect(agent.tools).toEqual(['file_search']);
    expect(agent.model_parameters).toEqual({ max_tokens: 512 });
    expect(agent.versions.some((v) => 'expected' in v)).toBe(false);
  });

  it('refuses a replay of the migration PATCH after the rollback (409, nothing written)', async () => {
    const api = gatewayAs(editor);
    const { trail, options } = trailOf();
    await planRetarget(list(), api, options);
    await applyRetarget(list(), api, { ...options, trail: trail.slice() });
    const migrated = trail.find((r) => r.outcome === 'migrated');
    await rollbackRetarget(list(), migrated, api, options);

    const replay = await harness.call(editor, 'patch', `/api/agents/${agentId}`, {
      ...TARGET,
      expected: {
        updatedAt: migrated.before.updatedAt,
        version: migrated.before.version,
        provider: SOURCE.provider,
        model: SOURCE.model,
      },
    });

    expect(replay.status).toBe(409);
    expect(replay.body.details).toEqual({
      code: 'agent_precondition_failed',
      fields: expect.arrayContaining(['updatedAt', 'version']),
    });
    const agent = await stored();
    expect(agent.model).toBe(SOURCE.model);
    expect(agent.versions).toHaveLength(3);
  });

  it('writes nothing for an editor without the agent CREATE permission', async () => {
    const api = gatewayAs(noCreate);
    const { trail, options } = trailOf();
    await planRetarget(list(), api, options);

    const applied = await applyRetarget(list(), api, { ...options, trail: trail.slice() });

    expect(applied.ok).toBe(false);
    /** The capability check is a read (EDIT); the missing CREATE refuses the PATCH itself. */
    expect(trail.at(-1).reasons).toEqual(['write_rejected:http_403']);
    await untouched();
  });

  it('writes nothing for a member without EDIT on the agent, whatever the precondition says', async () => {
    const api = gatewayAs(harness.plain);
    const { options } = trailOf();

    const plan = await planRetarget(list(), api, options).catch((error) => error);
    const direct = await harness.call(harness.plain, 'patch', `/api/agents/${agentId}`, {
      ...TARGET,
      expected: { version: 1, provider: SOURCE.provider, model: SOURCE.model },
    });

    /** `/expanded` is EDIT-gated: the read itself is refused, before any write is decided. */
    expect(plan).toMatchObject({ kind: 'rejected', code: 'http_403' });
    expect(direct.status).toBe(403);
    await untouched();
  });

  it('does not find a tenant-A agent from tenant B, and writes nothing there', async () => {
    const api = gatewayAs(harness.b);
    const { trail, options } = trailOf();
    const fromB = { ...list(), tenantId: harness.b.tenantId };

    await planRetarget(fromB, api, options);
    const applied = await applyRetarget(fromB, api, { ...options, trail: trail.slice() });
    const direct = await harness.call(harness.b, 'patch', `/api/agents/${agentId}`, {
      ...TARGET,
      expected: { version: 1, provider: SOURCE.provider, model: SOURCE.model },
    });

    expect(applied.ok).toBe(false);
    expect(trail.filter((r) => r.mode === 'plan').at(-1).reasons).toContain('not_found');
    expect([403, 404]).toContain(direct.status);
    await untouched();
  });

  it('does not reach a tenant-A agent from tenant B even with an ACL entry for it', async () => {
    const { b } = harness;
    /** A grant naming tenant B's user on tenant A's agent, as a leaked or forged entry would. */
    const shared = await insertAgent({ author: harness.a.userId, grantees: [editor, b] });
    agentId = shared;
    const api = gatewayAs(b);
    const { trail, options } = trailOf();
    const fromB = { ...list(), tenantId: b.tenantId };

    await planRetarget(fromB, api, options);
    const applied = await applyRetarget(fromB, api, { ...options, trail: trail.slice() });
    const read = await harness.call(b, 'get', `/api/agents/${shared}/expanded`);
    const direct = await harness.call(b, 'patch', `/api/agents/${shared}`, {
      ...TARGET,
      expected: { version: 1, provider: SOURCE.provider, model: SOURCE.model },
    });

    expect(applied.ok).toBe(false);
    expect(trail.filter((r) => r.mode === 'plan').at(-1).reasons).toContain('not_found');
    expect([403, 404]).toContain(read.status);
    expect([403, 404]).toContain(direct.status);
    await untouched();
  });

  it('refuses an invalid token before any agent is read', async () => {
    /** Not through `call`: a refused token reaches no database command for it to judge. */
    const token = jwt.sign({ id: editor.userId }, 'not-the-server-secret', { expiresIn: '1h' });
    const send = (method, url) =>
      request(harness.app)
        [method](url)
        .set('Authorization', `Bearer ${token}`)
        .set('User-Agent', BROWSER_USER_AGENT);

    const read = await send('get', `/api/agents/${agentId}/expanded`);
    const write = await send('patch', `/api/agents/${agentId}`).send({
      ...TARGET,
      expected: { version: 1, provider: SOURCE.provider, model: SOURCE.model },
    });

    expect(read.status).toBe(401);
    expect(write.status).toBe(401);
    await untouched();
  });

  it('keeps the MCP tools of an agent whose author may not use MCP, through migration and rollback', async () => {
    const id = await insertMcpAgent();
    const api = gatewayAs(noMcp);
    const { trail, options } = trailOf();

    await planRetarget(list(id), api, options);
    const applied = await applyRetarget(list(id), api, { ...options, trail: trail.slice() });
    const migrated = await stored(id);
    const record = trail.find((r) => r.outcome === 'migrated');
    const rolledBack = record ? await rollbackRetarget(list(id), record, api, options) : null;

    expect(applied).toEqual({ counts: { migrated: 1 }, ok: true, halted: false });
    expect(migrated.model).toBe(TARGET.model);
    expect(migrated.tools).toEqual(['file_search', mcpTool]);
    expect(migrated.mcpServerNames).toEqual(['docs']);
    expect(rolledBack?.outcome).toBe('rolled_back');
    const agent = await stored(id);
    expect(agent.model).toBe(SOURCE.model);
    expect(agent.tools).toEqual(['file_search', mcpTool]);
    expect(agent.mcpServerNames).toEqual(['docs']);
    expect(agent.versions.map((v) => v.model)).toEqual([SOURCE.model, TARGET.model, SOURCE.model]);
  });

  it('announces the precondition on the full agent read only, never cacheable', async () => {
    const expanded = await harness.call(editor, 'get', `/api/agents/${agentId}/expanded`);
    expect(expanded.status).toBe(200);
    expect(expanded.headers['x-agent-precondition']).toBe('supported');
    expect(expanded.headers['cache-control']).toBe('private, no-store');

    /** `GET /:id` is the VIEW card, even for an editor (labschat#662). */
    const basic = await harness.call(editor, 'get', `/api/agents/${agentId}`);
    expect(basic.status).toBe(200);
    expect(basic.headers['x-agent-precondition']).toBeUndefined();
    expect(basic.body).not.toHaveProperty('instructions');
  });

  describe('against a server without the precondition', () => {
    it('sends no PATCH and writes nothing, even for an author without MCP permission', async () => {
      const id = await insertMcpAgent();
      const { api, patches } = oldServerAs(noMcp);
      const { trail, options } = trailOf();

      await planRetarget(list(id), api, options);
      const applied = await applyRetarget(list(id), api, { ...options, trail: trail.slice() });

      expect(patches).toEqual([]);
      expect(applied.halted).toBe(true);
      expect(trail.at(-1).reasons).toEqual(['probe_failed:precondition_unsupported']);
      expect(trail.some((r) => r.outcome === 'writing')).toBe(false);
      await untouched(id);
    });

    it('sends no PATCH to the agent read after the stack was swapped to it mid-run', async () => {
      const second = await insertMcpAgent();
      const first = await insertAgent({ author: noMcp.userId, grantees: [noMcp] });
      /** New image for the first agent; the pool serves the old one from its PATCH on. */
      let swapped = false;
      const { api, patches } = oldServerAs(noMcp, () => swapped);
      const write = api.updateAgent;
      api.updateAgent = async (...args) => {
        await write(...args);
        swapped = true;
      };
      const { trail, options } = trailOf();

      await planRetarget(list(first, second), api, options);
      const applied = await applyRetarget(list(first, second), api, {
        ...options,
        trail: trail.slice(),
        maxFailures: 5,
      });

      expect(patches).toEqual([{ url: `/api/agents/${first}`, protected: true }]);
      expect(applied.halted).toBe(true);
      expect(trail.filter((r) => r.id === second).at(-1).reasons).toEqual([
        'probe_failed:precondition_unsupported',
      ]);
      await untouched(second);
    });

    it('refuses a rollback there before its PATCH, leaving the migrated agent as it was', async () => {
      const id = await insertMcpAgent();
      const { trail, options } = trailOf();
      await planRetarget(list(id), gatewayAs(noMcp), options);
      await applyRetarget(list(id), gatewayAs(noMcp), { ...options, trail: trail.slice() });
      const migrated = trail.find((r) => r.outcome === 'migrated');
      const before = await stored(id);
      const { api, patches } = oldServerAs(noMcp);

      const rollback = await rollbackRetarget(list(id), migrated, api, options);

      const agent = await stored(id);
      expect(patches).toEqual([]);
      expect(rollback.outcome).toBe('blocked');
      expect(rollback.reasons).toEqual(['probe_failed:precondition_unsupported']);
      expect(agent.model).toBe(TARGET.model);
      expect(agent.tools).toEqual(['file_search', mcpTool]);
      expect(agent.mcpServerNames).toEqual(['docs']);
      expect(agent.updatedAt.toISOString()).toBe(before.updatedAt.toISOString());
      expect(agent.versions).toHaveLength(2);
    });
  });
});
