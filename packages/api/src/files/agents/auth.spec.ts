import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { ResourceCapabilityMap } from '@librechat/data-schemas';
import { SystemRoles, ResourceType, PermissionBits } from 'librechat-data-provider';
import type { IUser } from '@librechat/data-schemas';
import {
  isSameTenant,
  checkAgentUploadAuth,
  canManageAgentFiles,
  agentTenantFileFilter,
  verifyAgentUploadPermission,
} from './auth';

jest.mock('@librechat/data-schemas', () => ({
  logger: { warn: jest.fn(), error: jest.fn() },
  ResourceCapabilityMap: jest.requireActual('@librechat/data-schemas').ResourceCapabilityMap,
}));

describe('checkAgentUploadAuth', () => {
  const agent = { _id: 'agent-object-id', author: { toString: () => 'owner-id' } };
  const getAgent = jest.fn().mockResolvedValue(agent);
  const checkPermission = jest.fn().mockResolvedValue(false);

  beforeEach(() => {
    jest.clearAllMocks();
    getAgent.mockResolvedValue(agent);
    checkPermission.mockResolvedValue(false);
  });

  it('denies a permanent upload with no tool resource from a user without edit permission', async () => {
    const result = await checkAgentUploadAuth(
      { userId: 'attacker-id', userRole: SystemRoles.USER, agentId: 'agent_victim01' },
      { getAgent, checkPermission },
    );

    expect(result.allowed).toBe(false);
    expect(checkPermission).toHaveBeenCalled();
  });

  it('allows a permanent upload with no tool resource when the user may edit the agent', async () => {
    checkPermission.mockResolvedValue(true);

    const result = await checkAgentUploadAuth(
      { userId: 'editor-id', userRole: SystemRoles.USER, agentId: 'agent_shared01' },
      { getAgent, checkPermission },
    );

    expect(result.allowed).toBe(true);
  });

  it('reports a missing agent to an admin rather than proceeding', async () => {
    getAgent.mockResolvedValue(null);

    const result = await checkAgentUploadAuth(
      { userId: 'admin-id', userRole: SystemRoles.ADMIN, agentId: 'missing-agent' },
      { getAgent, checkPermission },
    );

    expect(result).toMatchObject({ allowed: false, status: 404 });
  });

  it('allows the agent author without consulting permissions', async () => {
    const result = await checkAgentUploadAuth(
      { userId: 'owner-id', userRole: SystemRoles.USER, agentId: 'agent_own0001' },
      { getAgent, checkPermission },
    );

    expect(result.allowed).toBe(true);
    expect(checkPermission).not.toHaveBeenCalled();
  });

  it('asks only for view access on a message attachment', async () => {
    /* The attachment belongs to the conversation rather than the agent, so edit access is
     * too much. Skipping the check entirely was too little: the upload is validated under
     * the named agent's provider, so its rejections describe a record the caller may not
     * be allowed to see. */
    checkPermission.mockResolvedValue(true);

    const result = await checkAgentUploadAuth(
      {
        userId: 'viewer-id',
        userRole: SystemRoles.USER,
        agentId: 'agent_shared01',
        messageFile: 'true',
      },
      { getAgent, checkPermission },
    );

    expect(result.allowed).toBe(true);
    expect(checkPermission).toHaveBeenCalledWith(
      expect.objectContaining({ requiredPermission: PermissionBits.VIEW }),
    );
  });

  it('denies a message attachment naming an agent the caller cannot view', async () => {
    const result = await checkAgentUploadAuth(
      {
        userId: 'attacker-id',
        userRole: SystemRoles.USER,
        agentId: 'agent_victim01',
        messageFile: 'true',
      },
      { getAgent, checkPermission },
    );

    expect(result.allowed).toBe(false);
  });

  it('allows a message attachment in an ephemeral conversation', async () => {
    /* An ephemeral id names no stored agent, so there is nothing to authorize against and
     * nothing for the provider resolution to read. Requiring view access refuses every
     * attachment in those conversations. */
    const result = await checkAgentUploadAuth(
      {
        userId: 'any-user',
        userRole: SystemRoles.USER,
        agentId: 'ephemeral-convo-1',
        messageFile: 'true',
      },
      { getAgent, checkPermission },
    );

    expect(result.allowed).toBe(true);
    expect(getAgent).not.toHaveBeenCalled();
  });

  it('leaves an upload naming no agent alone', async () => {
    const result = await checkAgentUploadAuth(
      { userId: 'any-user', userRole: SystemRoles.USER, messageFile: 'true' },
      { getAgent, checkPermission },
    );

    expect(result.allowed).toBe(true);
    expect(getAgent).not.toHaveBeenCalled();
  });

  it('still denies when a tool resource is supplied without permission', async () => {
    const result = await checkAgentUploadAuth(
      {
        userId: 'attacker-id',
        userRole: SystemRoles.USER,
        agentId: 'agent_victim01',
        toolResource: 'context',
      },
      { getAgent, checkPermission },
    );

    expect(result.allowed).toBe(false);
  });
});

describe('verifyAgentUploadPermission', () => {
  const agent = { _id: 'agent-object-id', author: { toString: () => 'owner-id' } };
  const getAgent = jest.fn();
  const checkPermission = jest.fn();
  const makeRes = () => {
    const status = jest.fn();
    const res = { status, json: jest.fn() };
    status.mockReturnValue(res);
    return res as unknown as Parameters<typeof verifyAgentUploadPermission>[0]['res'];
  };
  const req = { user: { id: 'manager-id', role: SystemRoles.USER } } as unknown as Parameters<
    typeof verifyAgentUploadPermission
  >[0]['req'];

  beforeEach(() => {
    jest.clearAllMocks();
    getAgent.mockResolvedValue(agent);
    checkPermission.mockResolvedValue(false);
  });

  it('allows an upload the global capability permits after establishing the agent exists', async () => {
    /* The bypass lives here rather than at each route, because the two upload routes
     * answered it differently and an image upload was refused where a file one passed. */
    const denied = await verifyAgentUploadPermission({
      req,
      res: makeRes(),
      metadata: { agent_id: 'agent_victim01' },
      getAgent,
      checkPermission,
      hasUploadBypass: async () => true,
    });

    expect(denied).toBe(false);
    expect(getAgent).toHaveBeenCalled();
  });

  /** A repeated multipart field arrives as an array, which every later
   *  `startsWith` on the id would throw on. */
  it.each([[['agent_a', 'agent_b']], [{ id: 'agent_a' }], [42]])(
    'answers 400 for an agent_id that is not one string (%j)',
    async (agent_id) => {
      const res = makeRes();

      const denied = await verifyAgentUploadPermission({
        req,
        res,
        metadata: { agent_id },
        getAgent,
        checkPermission,
      });

      expect(denied).toBe(true);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(getAgent).not.toHaveBeenCalled();
    },
  );

  it('reports a missing agent rather than letting the capability waive it', async () => {
    getAgent.mockResolvedValue(null);
    const res = makeRes();

    const denied = await verifyAgentUploadPermission({
      req,
      res,
      metadata: { agent_id: 'missing-agent' },
      getAgent,
      checkPermission,
      hasUploadBypass: async () => true,
    });

    expect(denied).toBe(true);
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('denies the same upload when the capability is absent', async () => {
    const denied = await verifyAgentUploadPermission({
      req,
      res: makeRes(),
      metadata: { agent_id: 'agent_victim01' },
      getAgent,
      checkPermission,
      hasUploadBypass: async () => false,
    });

    expect(denied).toBe(true);
  });

  it('denies rather than allowing when the capability lookup throws', async () => {
    const denied = await verifyAgentUploadPermission({
      req,
      res: makeRes(),
      metadata: { agent_id: 'agent_victim01' },
      getAgent,
      checkPermission,
      hasUploadBypass: async () => {
        throw new Error('capability service unavailable');
      },
    });

    expect(denied).toBe(true);
  });
});

describe('canManageAgentFiles', () => {
  const agent = { _id: 'agent-object-id', author: 'owner-id' };
  const checkPermission = jest.fn();
  const hasCapability = jest.fn();
  const ask = (id: string, role?: string) =>
    canManageAgentFiles({ id, role } as IUser, agent, { checkPermission, hasCapability });

  beforeEach(() => {
    jest.clearAllMocks();
    checkPermission.mockResolvedValue(false);
    hasCapability.mockResolvedValue(false);
  });

  it('allows the author without consulting the ACL or the capability', async () => {
    await expect(ask('owner-id')).resolves.toBe(true);
    expect(checkPermission).not.toHaveBeenCalled();
    expect(hasCapability).not.toHaveBeenCalled();
  });

  it('asks the ACL for edit permission on the agent', async () => {
    checkPermission.mockResolvedValue(true);

    await expect(ask('editor-id', SystemRoles.USER)).resolves.toBe(true);
    expect(checkPermission).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'editor-id',
        role: SystemRoles.USER,
        resourceId: 'agent-object-id',
        requiredPermission: PermissionBits.EDIT,
      }),
    );
  });

  it('passes an absent role through so the ACL can resolve it from the database', async () => {
    await ask('editor-id');

    expect(checkPermission).toHaveBeenCalledWith(expect.objectContaining({ role: undefined }));
  });

  it('allows a holder of the agent-management capability with no ACL entry', async () => {
    hasCapability.mockResolvedValue(true);

    await expect(ask('admin-id', SystemRoles.ADMIN)).resolves.toBe(true);
    expect(hasCapability).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'admin-id' }),
      ResourceCapabilityMap[ResourceType.AGENT],
    );
  });

  it('denies a user with neither the ACL nor the capability', async () => {
    await expect(ask('stranger-id')).resolves.toBe(false);
  });

  describe('tenant boundary of the capability bypass', () => {
    const askAs = (tenantId: string | undefined, agentTenantId: string | undefined) =>
      canManageAgentFiles(
        { id: 'admin-id', role: SystemRoles.ADMIN, tenantId } as IUser,
        { ...agent, tenantId: agentTenantId },
        { checkPermission, hasCapability },
      );

    beforeEach(() => hasCapability.mockResolvedValue(true));

    it('allows the bypass inside the caller tenant', async () => {
      await expect(askAs('tenant-a', 'tenant-a')).resolves.toBe(true);
    });

    it('allows the bypass when neither side has a tenant', async () => {
      await expect(askAs(undefined, undefined)).resolves.toBe(true);
    });

    it("denies the bypass on another tenant's agent", async () => {
      await expect(askAs('tenant-a', 'tenant-b')).resolves.toBe(false);
      expect(hasCapability).not.toHaveBeenCalled();
    });

    it('denies the bypass to an account with no tenant on a tenant agent', async () => {
      await expect(askAs(undefined, 'tenant-b')).resolves.toBe(false);
    });

    it('denies the bypass to a tenant account on an untenanted agent', async () => {
      await expect(askAs('tenant-a', undefined)).resolves.toBe(false);
    });

    it('keeps an ACL grant valid regardless of tenant', async () => {
      checkPermission.mockResolvedValue(true);

      await expect(askAs('tenant-a', 'tenant-b')).resolves.toBe(true);
    });
  });

  it('denies the bypass when the capability lookup fails', async () => {
    hasCapability.mockRejectedValue(new Error('principals unavailable'));

    await expect(ask('stranger-id')).resolves.toBe(false);
  });
});

describe('agentTenantFileFilter', () => {
  let mongoServer: MongoMemoryServer;
  let connection: mongoose.Connection;
  let files: mongoose.mongo.Collection;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    connection = await mongoose.createConnection(mongoServer.getUri()).asPromise();
    files = connection.collection('agent_tenant_filter_files');
    await files.insertMany([
      { file_id: 'missing' },
      { file_id: 'null', tenantId: null },
      { file_id: 'empty', tenantId: '' },
      { file_id: 'a', tenantId: 'tenant-a' },
      { file_id: 'b', tenantId: 'tenant-b' },
    ]);
  });

  afterAll(async () => {
    await connection.close();
    await mongoServer.stop();
  });

  const select = async (tenantId?: string | null) => {
    const found = await files.find(agentTenantFileFilter({ tenantId })).toArray();
    return found.map((doc) => doc.file_id).sort();
  };

  it("selects only the agent's tenant", async () => {
    await expect(select('tenant-a')).resolves.toEqual(['a']);
  });

  it('selects every absent-tenant file, missing, null or empty, for an untenanted agent', async () => {
    await expect(select(undefined)).resolves.toEqual(['empty', 'missing', 'null']);
    await expect(select(null)).resolves.toEqual(['empty', 'missing', 'null']);
  });

  it('agrees with isSameTenant on every stored shape', async () => {
    const all = await files.find({}).toArray();
    for (const agentTenant of [undefined, null, '', 'tenant-a']) {
      const expected = all
        .filter((doc) => isSameTenant(doc.tenantId as string | null | undefined, agentTenant))
        .map((doc) => doc.file_id)
        .sort();
      await expect(select(agentTenant)).resolves.toEqual(expected);
    }
  });
});
