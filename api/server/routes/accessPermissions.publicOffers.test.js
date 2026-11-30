jest.mock('~/models', () => ({
  getAgent: jest.fn(),
  getRoleByName: jest.fn(),
  findMCPServerByObjectId: jest.fn(),
  getSkillById: jest.fn(),
  setShareGrantsCheck: jest.fn(),
}));

let mockShareOffersEnabled = true;
jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, _res, next) => next(),
  checkBan: (_req, _res, next) => next(),
  uaParser: (_req, _res, next) => next(),
  configMiddleware: (req, _res, next) => {
    req.config = { config: { shareOffers: { enabled: mockShareOffersEnabled } } };
    next();
  },
  canAccessResource: jest.fn(() => (_req, _res, next) => next()),
}));

jest.mock('~/server/middleware/checkPeoplePickerAccess', () => ({
  checkPeoplePickerAccess: jest.fn((_req, _res, next) => next()),
}));

jest.mock('~/server/middleware/roles/capabilities', () => ({
  hasCapability: jest.fn(),
}));

jest.mock('~/server/controllers/PermissionsController', () => ({
  getUserEffectivePermissions: jest.fn((_req, res) => res.json({ permissions: [] })),
  getAllEffectivePermissions: jest.fn((_req, res) => res.json({ permissions: [] })),
  updateResourcePermissions: jest.fn((_req, res) => res.json({ success: true })),
  getResourcePermissions: jest.fn((_req, res) => res.json({ permissions: [] })),
  getResourceRoles: jest.fn((_req, res) => res.json({ roles: [] })),
  searchPrincipals: jest.fn((_req, res) => res.json({ principals: [] })),
}));

const express = require('express');
const request = require('supertest');
const {
  SystemRoles,
  ResourceType,
  AccessRoleIds,
  PermissionTypes,
  Permissions,
} = require('librechat-data-provider');

const { updateResourcePermissions } = require('~/server/controllers/PermissionsController');
const { hasCapability } = require('~/server/middleware/roles/capabilities');
const accessPermissionsRouter = require('./accessPermissions');
const { getAgent, getRoleByName } = require('~/models');

/**
 * Public sharing while share offers are on (task #631): only an ADMIN may publish or
 * unpublish, a USER is refused even when its role carries SHARE_PUBLIC, and the ADMIN's
 * agent bypass stays fenced to its own tenant.
 */
describe('Access permissions: public sharing in offer mode', () => {
  const agentId = '507f1f77bcf86cd799439011';
  const promptGroupId = '507f1f77bcf86cd799439012';
  const ownTenant = 'tenant-a';
  let currentUser;

  const sharingPermissions = {
    [Permissions.SHARE]: true,
    [Permissions.SHARE_PUBLIC]: true,
  };

  const buildApp = () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = currentUser;
      next();
    });
    app.use('/api/permissions', accessPermissionsRouter);
    return app;
  };

  const put = (resourceType, resourceId, body) =>
    request(buildApp()).put(`/api/permissions/${resourceType}/${resourceId}`).send(body);

  const publishAgent = { public: true, publicAccessRoleId: AccessRoleIds.AGENT_VIEWER };
  const publishPrompt = { public: true, publicAccessRoleId: AccessRoleIds.PROMPTGROUP_VIEWER };

  beforeEach(() => {
    jest.clearAllMocks();
    mockShareOffersEnabled = true;
    hasCapability.mockResolvedValue(false);
    getRoleByName.mockResolvedValue({
      permissions: {
        [PermissionTypes.AGENTS]: sharingPermissions,
        [PermissionTypes.PROMPTS]: sharingPermissions,
        [PermissionTypes.REMOTE_AGENTS]: sharingPermissions,
        [PermissionTypes.MCP_SERVERS]: sharingPermissions,
        [PermissionTypes.SKILLS]: sharingPermissions,
        [PermissionTypes.SHARED_LINKS]: sharingPermissions,
      },
    });
    /** The agent lives in tenant-a; the admin lookup must carry the caller's tenant. */
    getAgent.mockImplementation(async (filter) =>
      filter._id === agentId && filter.tenantId === ownTenant ? { _id: agentId } : null,
    );
    currentUser = { id: 'caller', role: SystemRoles.USER, tenantId: ownTenant };
  });

  it.each([
    ['agent', ResourceType.AGENT, agentId, publishAgent],
    ['prompt group', ResourceType.PROMPTGROUP, promptGroupId, publishPrompt],
  ])('refuses a user publishing a %s with 403', async (_label, type, id, body) => {
    const response = await put(type, id, body);

    expect(response.status).toBe(403);
    expect(response.body.error).toBe('PUBLIC_SHARE_ADMIN_ONLY');
    expect(updateResourcePermissions).not.toHaveBeenCalled();
  });

  it.each([
    ['agent', ResourceType.AGENT, agentId, publishAgent],
    ['prompt group', ResourceType.PROMPTGROUP, promptGroupId, publishPrompt],
  ])('lets an admin publish a %s', async (_label, type, id, body) => {
    currentUser = { ...currentUser, role: SystemRoles.ADMIN };

    const response = await put(type, id, body);

    expect(response.status).toBe(200);
    expect(updateResourcePermissions).toHaveBeenCalledTimes(1);
  });

  it('lets an admin unpublish an agent', async () => {
    currentUser = { ...currentUser, role: SystemRoles.ADMIN };

    const response = await put(ResourceType.AGENT, agentId, { public: false });

    expect(response.status).toBe(200);
    expect(updateResourcePermissions).toHaveBeenCalledTimes(1);
  });

  it('keeps an admin from publishing an agent of another tenant', async () => {
    currentUser = { id: 'caller', role: SystemRoles.ADMIN, tenantId: 'tenant-b' };

    const response = await put(ResourceType.AGENT, agentId, publishAgent);

    expect(response.status).toBe(404);
    expect(getAgent).toHaveBeenCalledWith(
      expect.objectContaining({ _id: agentId, tenantId: 'tenant-b' }),
      '_id',
    );
    expect(updateResourcePermissions).not.toHaveBeenCalled();
  });

  it('still requires SHARE_PUBLIC from an admin role', async () => {
    currentUser = { ...currentUser, role: SystemRoles.ADMIN };
    getRoleByName.mockResolvedValue({
      permissions: {
        [PermissionTypes.AGENTS]: { [Permissions.SHARE]: true, [Permissions.SHARE_PUBLIC]: false },
      },
    });

    const response = await put(ResourceType.AGENT, agentId, publishAgent);

    expect(response.status).toBe(403);
    expect(updateResourcePermissions).not.toHaveBeenCalled();
  });

  describe('every catalog resource, in every public form', () => {
    const resourceId = '507f1f77bcf86cd799439013';
    const catalog = [
      ['remote agent', ResourceType.REMOTE_AGENT, 'remoteAgent'],
      ['prompt group', ResourceType.PROMPTGROUP, 'promptGroup'],
      ['MCP server', ResourceType.MCPSERVER, 'mcpServer'],
      ['skill', ResourceType.SKILL, 'skill'],
    ];
    const forms = (prefix) => [
      ['publish', { public: true, publicAccessRoleId: `${prefix}_viewer` }],
      ['raise the public role', { public: true, publicAccessRoleId: `${prefix}_editor` }],
      [
        'grant public in a batch',
        { updated: [{ type: 'public', id: null, accessRoleId: `${prefix}_editor` }] },
      ],
    ];
    const cases = catalog.flatMap(([label, type, prefix]) =>
      forms(prefix).map(([form, body]) => [form, label, type, body]),
    );

    it.each(cases)('refuses a user who tries to %s: %s', async (_label, _form, type, body) => {
      const response = await put(type, resourceId, body);

      expect(response.status).toBe(403);
      expect(response.body.error).toBe('PUBLIC_SHARE_ADMIN_ONLY');
      expect(updateResourcePermissions).not.toHaveBeenCalled();
    });

    it.each(cases)('lets an admin %s: %s', async (_label, _form, type, body) => {
      currentUser = { ...currentUser, role: SystemRoles.ADMIN };

      const response = await put(type, resourceId, body);

      expect(response.status).toBe(200);
      expect(updateResourcePermissions).toHaveBeenCalledTimes(1);
    });

    it('answers a batched public grant on an agent with PUBLIC_SHARE_ADMIN_ONLY', async () => {
      const response = await put(ResourceType.AGENT, agentId, {
        updated: [{ type: 'public', id: null, accessRoleId: AccessRoleIds.AGENT_EDITOR }],
      });

      expect(response.status).toBe(403);
      expect(response.body.error).toBe('PUBLIC_SHARE_ADMIN_ONLY');
      expect(updateResourcePermissions).not.toHaveBeenCalled();
    });

    it.each(catalog)('lets a user unpublish a %s', async (_label, type) => {
      const response = await put(type, resourceId, { public: false });

      expect(response.status).toBe(200);
      expect(updateResourcePermissions).toHaveBeenCalledTimes(1);
    });

    it.each(cases)(
      'leaves a user free to %s: %s when offers are off',
      async (_label, _form, type, body) => {
        mockShareOffersEnabled = false;

        const response = await put(type, resourceId, body);

        expect(response.status).toBe(200);
        expect(updateResourcePermissions).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['MCP server', ResourceType.MCPSERVER, 'mcpServer'],
      ['skill', ResourceType.SKILL, 'skill'],
    ])(
      'refuses a user granting a whole role on a %s, and lets an admin',
      async (_l, type, prefix) => {
        const body = {
          updated: [{ type: 'role', id: SystemRoles.USER, accessRoleId: `${prefix}_viewer` }],
        };

        const refused = await put(type, resourceId, body);
        expect(refused.status).toBe(403);
        expect(refused.body.error).toBe('PUBLIC_SHARE_ADMIN_ONLY');
        expect(updateResourcePermissions).not.toHaveBeenCalled();

        currentUser = { ...currentUser, role: SystemRoles.ADMIN };
        const allowed = await put(type, resourceId, body);
        expect(allowed.status).toBe(200);
        expect(updateResourcePermissions).toHaveBeenCalledTimes(1);
      },
    );

    it('leaves conversation shared links as they are: a user still makes one public', async () => {
      const response = await put(ResourceType.SHARED_LINK, resourceId, {
        public: true,
        publicAccessRoleId: AccessRoleIds.SHARED_LINK_VIEWER,
      });

      expect(response.status).toBe(200);
      expect(updateResourcePermissions).toHaveBeenCalledTimes(1);
    });
  });

  it('leaves a user with SHARE_PUBLIC free to publish when offers are off', async () => {
    mockShareOffersEnabled = false;

    const response = await put(ResourceType.AGENT, agentId, publishAgent);

    expect(response.status).toBe(200);
    expect(updateResourcePermissions).toHaveBeenCalledTimes(1);
  });
});
