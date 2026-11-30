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
} = require('@librechat/data-schemas');
const {
  PermissionTypes,
  Permissions,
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
 * - aclentries: api/server/controllers/PermissionsController.js matchesCurrentTenant.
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

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

async function createHarness() {
  process.env.CONFIG_PATH = path.join(__dirname, 'config.yaml');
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
      balanceBefore: 989,
      balanceAfter: 999,
      balanceReserved: 0,
      balanceAvailable: 999,
      transactionId: new mongoose.Types.ObjectId(),
      createdAt: new Date(),
      decidedAt: new Date(),
    });
    fixtures[tenantId.at(-1)] = {
      tenantId,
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
  // Boot seeds the system access roles (owner, editor, viewer) that ACL grants name.
  await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID }, () =>
    createMethods(mongoose).seedDefaultRoles(),
  );

  // Production boots these singletons in server/index.js; the harness mounts routes directly.
  require('~/config').createMCPServersRegistry(mongoose);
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
    'share',
  ]) {
    app.use(`/api/${name}`, require(`~/server/routes/${name}`));
  }
  app.use('/api/files', await require('~/server/routes/files').initialize());
  app.use('/api/permissions', require('~/server/routes/accessPermissions'));
  app.use('/api/balance', require('~/server/routes/balance'));
  for (const [url, module] of [
    ['roles', 'roles'],
    ['users', 'users'],
    ['balance-adjustments', 'balanceAdjustments'],
    ['weekly-resets', 'weeklyResets'],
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
  ];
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

  async function call(actor, method, url, body, upload) {
    const before = actor.tenantId === fixtures.a.tenantId ? await snapshotB() : undefined;
    let response;
    const commands = await probe.record(async () => {
      let pending = request(app)
        [method](url)
        .set('Authorization', `Bearer ${actor.token}`)
        .set('User-Agent', BROWSER_USER_AGENT);
      if (upload) {
        for (const [key, value] of Object.entries(body)) {
          pending = pending.field(key, value);
        }
        pending = pending.attach('file', Buffer.from('invasion fixture'), 'invasion.txt');
      } else {
        pending = pending.send(body);
      }
      response = await pending;
    });
    const violations = commands.filter(
      (command) =>
        !(command.scoped && command.tenantId === actor.tenantId) && !allowed(command, actor),
    );
    expect(violations).toEqual([]);
    // A ban or the non-browser guard answers before authorization runs, so it
    // would pass as a denial without proving anything about tenant isolation.
    expect(response.text).not.toMatch(/temporarily banned|Illegal request/);
    expect(commands.length).toBeGreaterThan(0);
    if (before) {
      expect(await snapshotB()).toEqual(before);
    }
    return response;
  }

  return {
    ...fixtures,
    app,
    models,
    call,
    probe,
    watched,
    inTenant: (actor, fn) => tenantStorage.run({ tenantId: actor.tenantId }, fn),
    async close() {
      probe.close();
      await mongoose.disconnect();
      await mongo.stop();
    },
  };
}

module.exports = { createHarness };
