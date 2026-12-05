const os = require('os');
const fs = require('fs');
const path = require('path');
const express = require('express');
const passport = require('passport');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const request = require('supertest');
const { randomUUID } = require('crypto');
const { MongoMemoryServer } = require('mongodb-memory-server');
const {
  createModels,
  createMethods,
  SYSTEM_TENANT_ID,
  attachTenantProbe,
  tenantStorage,
  SystemCapabilities,
  BASE_CONFIG_PRINCIPAL_ID,
} = require('@librechat/data-schemas');
const {
  PermissionTypes,
  Permissions,
  SystemRoles,
  ResourceType,
  PrincipalType,
  PrincipalModel,
} = require('librechat-data-provider');

/**
 * Aggregates that join by `_id` with the concise `$lookup` form, which the
 * probe cannot prove scoped. Sub-pipelines would let it, but DocumentDB rejects
 * them (regression in prompt.getPromptGroup.spec.ts), so each joined document
 * is dropped in application code when its tenant differs:
 * - promptgroups: packages/data-schemas/src/methods/prompt.ts getPromptGroup;
 * - aclentries: packages/api/src/acl/joins.ts scopeAclJoins (user, group and access role).
 */
const REVIEWED_JOINS = {
  promptgroups: ['prompts:productionId'],
  aclentries: ['accessroles:roleId', 'users:principalId', 'groups:principalId'],
};

/** Stages that only read: anything else, a collection-writing stage included, fails. */
const READ_STAGES = new Set(['$match', '$lookup', '$unwind', '$project', '$addFields', '$sort']);

/** The outer read must still pin the tenant first and write nowhere. */
function reviewedJoin(command, actor) {
  let pipeline;
  try {
    pipeline = JSON.parse(command.predicate);
  } catch {
    return false;
  }
  const expected = REVIEWED_JOINS[command.collection];
  if (
    !expected ||
    command.tenantId !== actor.tenantId ||
    JSON.stringify(pipeline[0]) !== JSON.stringify({ $match: { tenantId: actor.tenantId } }) ||
    !pipeline.every((stage) => Object.keys(stage).every((name) => READ_STAGES.has(name)))
  ) {
    return false;
  }
  const joins = pipeline
    .filter((stage) => stage.$lookup)
    .map(({ $lookup }) =>
      $lookup.foreignField === '_id' && !$lookup.pipeline && !$lookup.let
        ? `${$lookup.from}:${$lookup.localField}`
        : 'unreviewed',
    );
  return JSON.stringify(joins) === JSON.stringify(expected);
}

/**
 * A real MCP server (official SDK, streamable HTTP) on loopback, so an MCP
 * update passes inspection and reaches the tenant-scoped write instead of
 * stopping at an unreachable URL.
 */
async function startMcpServer() {
  const http = require('http');
  const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
  const {
    StreamableHTTPServerTransport,
  } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const sessions = new Map();
  const server = http.createServer(async (req, res) => {
    let transport = sessions.get(req.headers['mcp-session-id']);
    if (!transport) {
      transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
      await new McpServer({ name: 'tenant-invasion', version: '0.0.1' }).connect(transport);
    }
    await transport.handleRequest(req, res);
    if (transport.sessionId && !sessions.has(transport.sessionId)) {
      sessions.set(transport.sessionId, transport);
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`;
  return {
    address,
    url: `http://${address}/mcp`,
    async close() {
      await Promise.all([...sessions.values()].map((transport) => transport.close()));
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** The name of the MCP server the generated config defines in YAML only. */
const YAML_MCP_SERVER = 'yaml-only-tools';

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

async function createHarness() {
  const mcp = await startMcpServer();
  // The committed config plus the loopback MCP server's port, which exists only now.
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-invasion-'));
  process.env.CONFIG_PATH = path.join(configDir, 'config.yaml');
  fs.writeFileSync(
    process.env.CONFIG_PATH,
    `${fs.readFileSync(path.join(__dirname, 'config.yaml'), 'utf8')}` +
      `mcpSettings:\n  allowedDomains:\n    - '127.0.0.1'\n` +
      `  allowedAddresses:\n    - '${mcp.address}'\n` +
      // A server that exists only in librechat.yaml, never in the DB.
      `mcpServers:\n  ${YAML_MCP_SERVER}:\n    type: streamable-http\n    url: '${mcp.url}'\n` +
      `    startup: false\n`,
  );
  const mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri(), { monitorCommands: true });
  const models = createModels(mongoose);
  const fixtures = {};
  for (const tenantId of ['invasion-a', 'invasion-b']) {
    const userId = new mongoose.Types.ObjectId();
    const conversationId = randomUUID();
    const messageId = randomUUID();
    const fileId = randomUUID();
    const marker = `private-${tenantId}-${randomUUID()}`;
    const role = `INVASION_${tenantId}`;
    const permissions = Object.fromEntries(
      Object.values(PermissionTypes).map((type) => [
        type,
        Object.fromEntries(Object.values(Permissions).map((permission) => [permission, true])),
      ]),
    );
    await models.User.collection.insertOne({
      _id: userId,
      tenantId,
      email: 'same@example.test',
      name: marker,
      provider: 'local',
      role,
      emailVerified: true,
    });
    await models.Role.collection.insertOne({ tenantId, name: role, permissions });
    await models.Role.collection.insertOne({
      tenantId,
      name: 'SHARED_ROLE',
      description: marker,
      permissions,
    });
    await models.SystemGrant.collection.insertMany(
      Object.values(SystemCapabilities).map((capability) => ({
        tenantId,
        principalType: PrincipalType.USER,
        principalId: userId,
        capability,
      })),
    );
    // A role grant: the only principal type the admin grant routes accept.
    await models.SystemGrant.collection.insertOne({
      tenantId,
      principalType: PrincipalType.ROLE,
      principalId: role,
      capability: SystemCapabilities.READ_USAGE,
    });
    await models.Conversation.collection.insertOne({
      tenantId,
      conversationId,
      user: String(userId),
      title: marker,
      endpoint: 'agents',
      model: 'test-model',
      messages: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await models.Message.collection.insertOne({
      tenantId,
      conversationId,
      messageId,
      user: String(userId),
      text: marker,
      sender: 'User',
      isCreatedByUser: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await models.File.collection.insertOne({
      tenantId,
      file_id: fileId,
      user: userId,
      filename: marker,
      text: marker,
      filepath: '/unused/invasion.txt',
      type: 'text/plain',
      source: 'text',
      bytes: 12,
    });
    const agentId = `agent_${randomUUID()}`;
    const scheduleId = randomUUID();
    const resourceIds = {};
    for (const [model, resourceType, data] of [
      [
        models.Agent,
        ResourceType.AGENT,
        {
          id: agentId,
          name: marker,
          instructions: marker,
          provider: 'openAI',
          model: 'test-model',
          author: userId,
          versions: [],
        },
      ],
      [
        models.Skill,
        ResourceType.SKILL,
        {
          name: `skill-${tenantId}`,
          description: marker,
          body: marker,
          author: userId,
        },
      ],
      [models.PromptGroup, ResourceType.PROMPTGROUP, { name: marker, author: userId }],
      [
        models.MCPServer,
        ResourceType.MCPSERVER,
        {
          serverName: `server-${tenantId}`,
          title: marker,
          author: userId,
          config: { type: 'streamable-http', url: 'https://example.invalid/mcp' },
        },
      ],
    ]) {
      const id = new mongoose.Types.ObjectId();
      await model.collection.insertOne({ _id: id, tenantId, ...data });
      await models.AclEntry.collection.insertOne({
        tenantId,
        resourceType,
        resourceId: id,
        principalType: PrincipalType.USER,
        principalModel: PrincipalModel.USER,
        principalId: userId,
        permBits: 31,
      });
      resourceIds[model.modelName] = String(id);
    }
    // The group's production prompt, joined by getPromptGroup's reviewed $lookup.
    const promptId = new mongoose.Types.ObjectId();
    await models.Prompt.collection.insertOne({
      _id: promptId,
      tenantId,
      groupId: new mongoose.Types.ObjectId(resourceIds.PromptGroup),
      author: userId,
      prompt: marker,
      type: 'text',
    });
    await models.PromptGroup.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(resourceIds.PromptGroup) },
      { $set: { productionId: promptId } },
    );
    resourceIds.Prompt = String(promptId);
    const groupId = new mongoose.Types.ObjectId();
    await models.Group.collection.insertOne({
      _id: groupId,
      tenantId,
      name: marker,
      description: marker,
      memberIds: [String(userId)],
      source: 'local',
    });
    resourceIds.Group = String(groupId);
    // A tenant override in the access-role catalog, beside the unstamped system roles.
    await models.AccessRole.collection.insertOne({
      tenantId,
      accessRoleId: `invasion_${tenantId}`,
      name: marker,
      resourceType: ResourceType.AGENT,
      permBits: 1,
    });
    await models.Transaction.collection.insertOne({
      tenantId,
      user: userId,
      conversationId,
      tokenType: 'prompt',
      model: 'test-model',
      context: marker,
      rawAmount: -10,
      tokenValue: -10,
      rate: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const memoryId = new mongoose.Types.ObjectId();
    await models.MemoryEntry.collection.insertOne({
      _id: memoryId,
      tenantId,
      userId,
      key: 'private_memory',
      value: marker,
      tokenCount: 4,
    });
    await models.Schedule.collection.insertOne({
      tenantId,
      id: scheduleId,
      user: userId,
      name: marker,
      prompt: marker,
      agent_id: agentId,
      cadence: { frequency: 'daily', hour: 12, minute: 0 },
      timezone: 'UTC',
      target: { type: 'new' },
      enabled: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const operationId = randomUUID();
    const resetId = randomUUID();
    const shareId = randomUUID();
    await models.SharedLink.collection.insertOne({
      tenantId,
      shareId,
      conversationId,
      user: String(userId),
      title: marker,
      messages: [],
    });
    // The owner's own VIEW grant: a share resolves only through its ACL.
    const share = await models.SharedLink.collection.findOne({ shareId });
    await models.AclEntry.collection.insertOne({
      tenantId,
      resourceType: ResourceType.SHARED_LINK,
      resourceId: share._id,
      principalType: PrincipalType.USER,
      principalModel: PrincipalModel.USER,
      principalId: userId,
      permBits: 15,
    });
    const balanceId = new mongoose.Types.ObjectId();
    const windowStart = new Date('2026-11-30T00:00:00Z');
    await models.Balance.collection.insertOne({
      _id: balanceId,
      tenantId,
      user: userId,
      tokenCredits: tenantId.endsWith('a') ? 100 : 999,
      weeklyLimit: { general: 100, premium: 50 },
      weekly: {
        windowStart,
        used: { general: 10, premium: 2 },
        reserved: { general: 0, premium: 0 },
        resets: [
          {
            operationId: resetId,
            transactionId: new mongoose.Types.ObjectId(),
            applied: true,
            at: new Date(),
            actor: String(userId),
            reason: marker,
            bar: 'both',
            windowStart,
            resetsThisWeek: 1,
          },
        ],
      },
    });
    await models.AdminBalanceOperation.collection.insertOne({
      _id: operationId,
      tenantId,
      user: userId,
      balanceId,
      deltaCredits: 10,
      reason: marker,
      requestedBy: { id: String(userId), email: 'same@example.test' },
      state: 'applied',
      auditDue: false,
      balanceBefore: 989,
      balanceAfter: 999,
      balanceReserved: 0,
      balanceAvailable: 999,
      transactionId: new mongoose.Types.ObjectId(),
      createdAt: new Date(),
      decidedAt: new Date(),
    });
    // Admin configuration: an override for a role both tenants name, and a pending invite.
    await models.Config.collection.insertOne({
      tenantId,
      principalType: PrincipalType.ROLE,
      principalId: 'SHARED_ROLE',
      principalModel: PrincipalModel.ROLE,
      priority: 10,
      overrides: { interface: { customWelcome: marker } },
      tombstones: [],
      isActive: true,
      configVersion: 1,
    });
    // An MCP server that exists only in this tenant's effective config: a db.configs
    // override on the base principal every user of every tenant resolves, so only
    // the tenant filter keeps B's out of A. Seeded before any request caches it.
    const configServer = `config-only-${tenantId}`;
    await models.Config.collection.insertOne({
      tenantId,
      principalType: PrincipalType.ROLE,
      principalId: BASE_CONFIG_PRINCIPAL_ID,
      principalModel: PrincipalModel.ROLE,
      priority: 10,
      overrides: {
        mcpServers: { [configServer]: { type: 'streamable-http', url: mcp.url, startup: false } },
      },
      tombstones: [],
      isActive: true,
      configVersion: 1,
    });
    const inviteId = new mongoose.Types.ObjectId();
    await models.Token.collection.insertOne({
      _id: inviteId,
      tenantId,
      userId: new mongoose.Types.ObjectId(),
      email: `${marker}@invite.test`,
      token: `invite-${randomUUID()}`,
      type: 'invite',
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3600000),
    });
    // The invite routes still gate on the legacy ADMIN role, not on capabilities.
    const adminId = new mongoose.Types.ObjectId();
    await models.User.collection.insertOne({
      _id: adminId,
      tenantId,
      email: `admin-${tenantId}@example.test`,
      name: `admin ${tenantId}`,
      provider: 'local',
      role: SystemRoles.ADMIN,
      emailVerified: true,
    });
    fixtures[tenantId.at(-1)] = {
      tenantId,
      inviteId: String(inviteId),
      configServer,
      inviteEmail: `${marker}@invite.test`,
      admin: {
        tenantId,
        userId: String(adminId),
        token: jwt.sign({ id: String(adminId) }, process.env.JWT_SECRET, { expiresIn: '1h' }),
      },
      userId: String(userId),
      conversationId,
      messageId,
      fileId,
      marker,
      role,
      agentId,
      scheduleId,
      memoryId: String(memoryId),
      resourceIds,
      operationId,
      resetId,
      shareId,
      windowStart,
      token: jwt.sign({ id: String(userId) }, process.env.JWT_SECRET, { expiresIn: '1h' }),
    };
  }

  // Same tenant and role as A, without any system capability: the ordinary
  // customer, who must be refused by ACL rather than reach a handler at all.
  const plainId = new mongoose.Types.ObjectId();
  await models.User.collection.insertOne({
    _id: plainId,
    tenantId: fixtures.a.tenantId,
    email: 'plain@example.test',
    name: 'plain member',
    provider: 'local',
    role: fixtures.a.role,
    emailVerified: true,
  });
  fixtures.plain = {
    tenantId: fixtures.a.tenantId,
    userId: String(plainId),
    token: jwt.sign({ id: String(plainId) }, process.env.JWT_SECRET, { expiresIn: '1h' }),
  };
  // A platform operator: tenant-A admin access plus one platform-wide (unstamped)
  // grant, the only kind the platform-only skill sync credential routes accept.
  const operatorId = new mongoose.Types.ObjectId();
  await models.User.collection.insertOne({
    _id: operatorId,
    tenantId: fixtures.a.tenantId,
    email: 'operator@example.test',
    name: 'platform operator',
    provider: 'local',
    role: fixtures.a.role,
    emailVerified: true,
  });
  await models.SystemGrant.collection.insertMany([
    {
      tenantId: fixtures.a.tenantId,
      principalType: PrincipalType.USER,
      principalId: operatorId,
      capability: SystemCapabilities.ACCESS_ADMIN,
    },
    {
      principalType: PrincipalType.USER,
      principalId: operatorId,
      capability: SystemCapabilities.MANAGE_SKILLS,
    },
  ]);
  fixtures.operator = {
    tenantId: fixtures.a.tenantId,
    userId: String(operatorId),
    token: jwt.sign({ id: String(operatorId) }, process.env.JWT_SECRET, { expiresIn: '1h' }),
  };

  // A balance operation of B whose requester ID is A's administrator's: only the
  // tenant filter, not the requester filter, keeps it out of A's reconciliation.
  fixtures.b.decoyOperationId = randomUUID();
  await models.AdminBalanceOperation.collection.insertOne({
    _id: fixtures.b.decoyOperationId,
    tenantId: fixtures.b.tenantId,
    user: new mongoose.Types.ObjectId(fixtures.b.userId),
    balanceId: new mongoose.Types.ObjectId(),
    deltaCredits: 1,
    reason: fixtures.b.marker,
    requestedBy: { id: fixtures.a.userId, email: 'same@example.test' },
    state: 'applied',
    auditDue: false,
    balanceBefore: 998,
    balanceAfter: 999,
    balanceReserved: 0,
    balanceAvailable: 999,
    transactionId: new mongoose.Types.ObjectId(),
    createdAt: new Date(),
    decidedAt: new Date(),
  });

  const methods = createMethods(mongoose);
  // One entry in each tenant's audit chain, naming that tenant's marker.
  for (const actor of [fixtures.a, fixtures.b]) {
    const entry = await methods.recordAuditEntry(
      {
        action: 'grant.assigned',
        actor: { type: 'user', id: actor.userId, name: actor.marker },
        target: { type: 'role', id: actor.role, name: actor.marker },
        tenantId: actor.tenantId,
      },
      { failClosed: true },
    );
    actor.auditId = String(entry._id);
  }

  // Boot seeds the system access roles (owner, editor, viewer) that ACL grants name.
  await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID }, () => methods.seedDefaultRoles());

  // Production boots these singletons in server/index.js; the harness mounts routes directly.
  // As initializeMCPs does, with the loopback MCP server allowlisted.
  require('~/config').createMCPServersRegistry(mongoose, ['127.0.0.1'], [mcp.address]);
  // ai-tokenizer loads its encoding through a dynamic import that Jest's CJS VM rejects.
  jest
    .spyOn(require('@librechat/api').Tokenizer, 'getTokenCount')
    .mockImplementation((text) => Math.ceil(String(text).length / 4));

  const app = express();
  app.use(express.json());
  // Express 5 exposes `req.ip` as a getter. checkBan reassigns it, which only
  // throws here because Babel compiles the route modules as strict mode.
  app.use((req, _res, next) => {
    Object.defineProperty(req, 'ip', { value: req.ip, writable: true, configurable: true });
    next();
  });
  app.use(passport.initialize());
  passport.use(require('~/strategies/jwtStrategy')());
  const { capabilityContextMiddleware } = require('~/server/middleware/roles/capabilities');
  app.use(capabilityContextMiddleware);
  for (const name of [
    'convos',
    'messages',
    'roles',
    'agents',
    'skills',
    'prompts',
    'mcp',
    'memories',
    'schedules',
  ]) {
    app.use(`/api/${name}`, require(`~/server/routes/${name}`));
  }
  // As server/index.js mounts it: public links resolve before authentication.
  const { preAuthTenantMiddleware } = require('@librechat/api');
  app.use('/api/share', preAuthTenantMiddleware, require('~/server/routes/share'));
  app.use('/api/files', await require('~/server/routes/files').initialize());
  app.use('/api/permissions', require('~/server/routes/accessPermissions'));
  app.use('/api/balance', require('~/server/routes/balance'));
  for (const [url, module] of [
    ['roles', 'roles'],
    ['users', 'users'],
    ['balance-adjustments', 'balanceAdjustments'],
    ['weekly-resets', 'weeklyResets'],
    ['weekly-usage', 'weeklyUsage'],
    ['grants', 'grants'],
    ['groups', 'groups'],
    ['audit-log', 'audit'],
    ['balance-audit', 'balanceAudit'],
    ['invites', 'invites'],
    ['config', 'config'],
    ['skills', 'skills'],
  ]) {
    app.use(`/api/admin/${url}`, require(`~/server/routes/admin/${module}`));
  }
  // A missing mount must never look like a successful cross-tenant denial.
  app.use((_req, res) => res.status(501).json({ error: 'Unmatched invasion route' }));
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.name }));
  const watched = Object.values(models)
    .filter((model) => model.schema[Symbol.for('librechat:tenantIsolation')])
    .map((model) => model.collection.collectionName);
  const probe = attachTenantProbe(mongoose.connection, watched);

  const protectedModels = [
    'User',
    'Role',
    'Conversation',
    'Message',
    'File',
    'Agent',
    'AclEntry',
    'Skill',
    'PromptGroup',
    'MCPServer',
    'MemoryEntry',
    'Schedule',
    'Balance',
    'AdminBalanceOperation',
    'SharedLink',
    'Transaction',
    'SystemGrant',
    'Prompt',
    'AccessRole',
    'Group',
    'Config',
    'Token',
    // Not tenant-isolated (one hash chain per tenant), but stamped: B's chain must not grow.
    'AuditLog',
  ];
  /**
   * canAccessSharedLink (packages/api/src/shared-links/access.ts) resolves a link
   * by its secret shareId system-wide, then checks the viewer's ACL inside the
   * share's own tenant. Those reads answer only "may this viewer open it": the
   * link by exact shareId, and the viewer's own identity and the share's ACL
   * rows in the owner's tenant. The response is still judged by the spec.
   */
  function sharedLinkAccess(command, filter, actor) {
    const keys = Object.keys(filter ?? {}).sort();
    if (command.collection === models.SharedLink.collection.collectionName) {
      return (
        command.commandName === 'find' &&
        command.tenantId == null &&
        JSON.stringify(keys) === JSON.stringify(['$or', 'shareId']) &&
        typeof filter.shareId === 'string' &&
        Array.isArray(filter.$or) &&
        filter.$or.every((clause) => Object.keys(clause).join() === 'expiredAt')
      );
    }
    if (!command.scoped || command.commandName !== 'find') {
      return false;
    }
    if (command.collection === models.AclEntry.collection.collectionName) {
      return (
        filter.resourceType === ResourceType.SHARED_LINK &&
        typeof filter.resourceId === 'string' &&
        Array.isArray(filter.$or) &&
        filter.$or.every(
          (clause) =>
            clause.principalType === PrincipalType.PUBLIC ||
            (clause.principalType === PrincipalType.USER && clause.principalId === actor.userId),
        )
      );
    }
    if (command.collection === models.User.collection.collectionName) {
      return (
        JSON.stringify(keys) === JSON.stringify(['_id', 'tenantId']) && filter._id === actor.userId
      );
    }
    if (command.collection === models.Group.collection.collectionName) {
      return (
        JSON.stringify(keys) === JSON.stringify(['memberIds', 'tenantId']) &&
        filter.memberIds === actor.userId
      );
    }
    return false;
  }

  async function snapshotB() {
    return Promise.all(
      protectedModels.map(async (name) => [
        name,
        await models[name].collection
          .find({ tenantId: fixtures.b.tenantId })
          .sort({ _id: 1 })
          .toArray(),
      ]),
    );
  }

  /**
   * Reviewed exceptions to the probe's "pins the active tenant" rule. Each one
   * must stay unable to return another tenant's row; anything else fails.
   */
  function allowed(command, actor) {
    let filter;
    try {
      [filter] = JSON.parse(command.predicate);
    } catch {
      return false;
    }
    // JWT's sole system read: exactly the signed principal's immutable ID.
    if (
      command.collection === models.User.collection.collectionName &&
      command.commandName === 'find' &&
      command.tenantId == null
    ) {
      return command.predicate === JSON.stringify([{ _id: actor.userId }]);
    }
    // System access roles (owner, editor, viewer) are a shared catalog stored
    // unstamped; visibleTenantRoles (packages/data-schemas/src/methods/accessRole.ts)
    // reads them with the caller's own overrides from system context, bounded to
    // the captured tenant. The catalog holds definitions, not user data.
    if (
      command.collection === models.AccessRole.collection.collectionName &&
      command.commandName === 'find' &&
      command.tenantId == null
    ) {
      return JSON.stringify(filter?.tenantId) === JSON.stringify({ $in: [actor.tenantId, null] });
    }
    if (sharedLinkAccess(command, filter, actor)) {
      return true;
    }
    if (command.commandName === 'aggregate') {
      return reviewedJoin(command, actor);
    }
    // Subagent checkpoint pruning (packages/api/src/agents/checkpoints/pruning.ts)
    // also reads the owner's own pre-backfill rows: active tenant or unstamped,
    // and always pinned to the caller's user ID, so no stamped B row can match.
    return (
      command.collection === models.Conversation.collection.collectionName &&
      command.commandName === 'find' &&
      command.tenantId === actor.tenantId &&
      filter?.user === actor.userId &&
      JSON.stringify(filter.tenantId) === JSON.stringify({ $in: [actor.tenantId, null] })
    );
  }

  /**
   * Runs `fn` as `actor` and judges every Mongo command it issued: pinned to the
   * actor's tenant or a reviewed exception, B left byte-identical when the
   * actor is anyone but B (A's members or an anonymous caller), and, with
   * `touches`, the named collection actually reached. `silent` admits work that
   * issues no Mongo command at all; anything it does issue is still judged.
   */
  async function judge(actor, fn, { touches, silent = false } = {}) {
    const before = actor.tenantId !== fixtures.b.tenantId ? await snapshotB() : undefined;
    let result;
    const commands = await probe.record(async () => {
      result = await fn();
    });
    const violations = commands.filter(
      (command) =>
        !(command.scoped && command.tenantId === actor.tenantId) && !allowed(command, actor),
    );
    expect(violations).toEqual([]);
    if (!silent) {
      expect(commands.length).toBeGreaterThan(0);
    }
    if (touches) {
      expect(commands.map((command) => command.collection)).toContain(touches);
    }
    if (before) {
      expect(await snapshotB()).toEqual(before);
    }
    return { result, commands };
  }

  /**
   * One HTTP request as `actor`, judged as above. `touches` matters because the
   * JWT read alone satisfies "some command ran" for a route that refused early.
   */
  async function call(actor, method, url, body, { upload = false, touches, headers = {} } = {}) {
    const { result: response, commands } = await judge(
      actor,
      () => {
        let pending = request(app)[method](url).set('User-Agent', BROWSER_USER_AGENT).set(headers);
        if (actor.token) {
          pending = pending.set('Authorization', `Bearer ${actor.token}`);
        }
        if (!upload) {
          return pending.send(body);
        }
        for (const [key, value] of Object.entries(body)) {
          pending = pending.field(key, value);
        }
        return pending.attach('file', Buffer.from('invasion fixture'), 'invasion.txt');
      },
      { touches },
    );
    // A ban or the non-browser guard answers before authorization runs, so it
    // would pass as a denial without proving anything about tenant isolation.
    expect(response.text).not.toMatch(/temporarily banned|Illegal request/);
    response.commands = commands;
    return response;
  }

  return {
    ...fixtures,
    app,
    models,
    call,
    judge,
    allowed,
    probe,
    /** No session at all: the caller a public link is meant to refuse when it is not public. */
    anonymous: {},
    watched,
    inTenant: (actor, fn) => tenantStorage.run({ tenantId: actor.tenantId }, fn),
    mcpUrl: mcp.url,
    yamlMcpServer: YAML_MCP_SERVER,
    async close() {
      await mcp.close();
      fs.rmSync(configDir, { recursive: true, force: true });
      probe.close();
      await mongoose.disconnect();
      await mongo.stop();
    },
  };
}

module.exports = { createHarness, BROWSER_USER_AGENT };
