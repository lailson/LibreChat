// The shared setup replaces ~/config with a logger stub; these suites boot the real routes.
jest.unmock('~/config');
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.SEARCH = 'false';
process.env.USE_REDIS = 'false';

const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { randomUUID } = require('crypto');
const {
  ResourceType,
  PrincipalType,
  PrincipalModel,
  PermissionBits,
} = require('librechat-data-provider');
const { createHarness } = require('./harness');

const DENIED = [403, 404];
const MCP_TOOL = `lookup_mcp_${randomUUID()}`;
const INSTRUCTIONS = `instructions-${randomUUID()}`;
const SENSITIVE = ['instructions', 'tenantId', 'tool_resources', 'actions', 'versions'];

/**
 * GET /api/agents/:id serves a user holding only VIEW the agent's card, never its
 * configuration. Express passes `next` as the handler's third argument, which once
 * reached the controller as its "expanded" flag and served the full agent to VIEW
 * (labschat#662). Whoever may edit the agent (EDIT on the ACL, or the agents
 * capability that also opens /expanded) still gets the full agent there: the
 * agent editor builds its form from that read, and a card would save over the
 * configuration (labschat#396).
 */
describe('agent read by permission', () => {
  let harness;
  let agentId;
  let viewer;
  let owner;
  let editor;

  /** A user of `tenantId` with a JWT, the way the harness makes its own fixtures. */
  async function createUser(tenantId, role) {
    const userId = new mongoose.Types.ObjectId();
    await harness.models.User.collection.insertOne({
      _id: userId,
      tenantId,
      email: `${randomUUID()}@example.test`,
      name: 'viewer',
      provider: 'local',
      role,
      emailVerified: true,
    });
    return {
      tenantId,
      userId: String(userId),
      token: jwt.sign({ id: String(userId) }, process.env.JWT_SECRET, { expiresIn: '1h' }),
    };
  }

  /** An ACL entry stored under `tenantId`, granting `permBits` on the agent. */
  async function grant(tenantId, resourceId, principalId, permBits) {
    await harness.models.AclEntry.collection.insertOne({
      tenantId,
      resourceType: ResourceType.AGENT,
      resourceId,
      principalType: PrincipalType.USER,
      principalModel: PrincipalModel.USER,
      principalId: new mongoose.Types.ObjectId(principalId),
      permBits,
    });
  }

  beforeAll(async () => {
    harness = await createHarness();
    const { a, models } = harness;
    owner = await createUser(a.tenantId, a.role);
    editor = await createUser(a.tenantId, a.role);
    viewer = await createUser(a.tenantId, a.role);
    agentId = `agent_${randomUUID()}`;
    const _id = new mongoose.Types.ObjectId();
    const now = new Date();
    const fields = {
      id: agentId,
      name: 'Synthetic viewable agent',
      instructions: INSTRUCTIONS,
      provider: 'openAI',
      model: 'gpt-5.4-mini',
      tools: ['file_search', 'web_search', MCP_TOOL],
      model_parameters: { max_tokens: 512, maxContextTokens: 20000 },
      author: new mongoose.Types.ObjectId(owner.userId),
    };
    await models.Agent.collection.insertOne({
      _id,
      tenantId: a.tenantId,
      ...fields,
      versions: [{ ...fields, createdAt: now, updatedAt: now }],
      createdAt: now,
      updatedAt: now,
    });
    const all =
      PermissionBits.VIEW | PermissionBits.EDIT | PermissionBits.DELETE | PermissionBits.SHARE;
    await grant(a.tenantId, _id, owner.userId, all);
    await grant(a.tenantId, _id, editor.userId, PermissionBits.VIEW | PermissionBits.EDIT);
    await grant(a.tenantId, _id, viewer.userId, PermissionBits.VIEW);
    // A's administrator gets no ACL entry: it reads through the agents capability alone.

    const outsider = await createUser(harness.b.tenantId, harness.b.role);
    // A forged grant stamped with A's tenant must not let B's user through either.
    await grant(a.tenantId, _id, outsider.userId, PermissionBits.VIEW);
    harness.outsider = outsider;
  }, 120000);
  afterAll(async () => {
    await harness?.close();
  });

  it('serves the same-tenant viewer only the basic card', async () => {
    const response = await harness.call(viewer, 'get', `/api/agents/${agentId}`);
    expect(response.status).toBe(200);
    expect(response.body.id).toBe(agentId);
    expect(response.body.name).toBe('Synthetic viewable agent');
    // The chat input's upload targets, and nothing else the agent is configured with.
    expect(response.body.tools).toEqual(['file_search']);
    // What the chat reads for any reader (context meter); sampling settings stay out.
    expect(response.body.model_parameters).toEqual({ maxContextTokens: 20000 });
    expect(response.text).not.toContain(MCP_TOOL);
    for (const field of SENSITIVE) {
      expect(response.body).not.toHaveProperty(field);
    }
    expect(response.text).not.toContain(INSTRUCTIONS);
    expect(response.headers['x-agent-precondition']).toBeUndefined();
  });

  it('refuses the same-tenant viewer the expanded agent', async () => {
    const response = await harness.call(viewer, 'get', `/api/agents/${agentId}/expanded`);
    expect(response.status).toBe(403);
    expect(response.text).not.toContain(INSTRUCTIONS);
  });

  /** Who may edit: the owner and an editor by ACL, A's administrator by capability. */
  const editors = () => [
    ['owner', owner],
    ['editor', editor],
    ['administrator', harness.a],
  ];

  it.each([
    ['GET /:id', ''],
    ['GET /:id/expanded', '/expanded'],
  ])('serves the full agent on %s to whoever may edit it', async (_route, suffix) => {
    for (const [name, actor] of editors()) {
      const response = await harness.call(actor, 'get', `/api/agents/${agentId}${suffix}`);
      expect({ name, status: response.status }).toEqual({ name, status: 200 });
      expect(response.body.instructions).toBe(INSTRUCTIONS);
      expect(response.body.tools).toEqual(['file_search', 'web_search', MCP_TOOL]);
      expect(response.body.model_parameters).toEqual({ max_tokens: 512, maxContextTokens: 20000 });
      expect(response.headers['x-agent-precondition']).toBe('supported');
      expect(response.headers['cache-control']).toBe('private, no-store');
    }
  });

  it.each([
    ['basic', ''],
    ['expanded', '/expanded'],
  ])('denies a user of another tenant the %s agent', async (_name, suffix) => {
    const response = await harness.call(harness.outsider, 'get', `/api/agents/${agentId}${suffix}`);
    expect(DENIED).toContain(response.status);
    expect(response.text).not.toContain(INSTRUCTIONS);
    expect(response.text).not.toContain(agentId);
  });
});
