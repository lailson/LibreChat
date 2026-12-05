import { SystemCapabilities } from '@librechat/data-schemas';
import { Tools, PermissionBits, ResourceType } from 'librechat-data-provider';
import type { IUser } from '@librechat/data-schemas';
import type { AgentReadScopeDeps } from './card';
import { canReadFullAgent, projectAgentCardTools, projectAgentCardModelParameters } from './card';

describe('projectAgentCardTools', () => {
  it('keeps only the upload-target tools, in stored order', () => {
    const tools = [
      Tools.execute_code,
      'lookup_mcp_docs',
      Tools.web_search,
      'action_abc_domain',
      Tools.file_search,
    ];

    expect(projectAgentCardTools(tools)).toEqual([Tools.execute_code, Tools.file_search]);
  });

  it('returns an empty list for missing or malformed tools', () => {
    expect(projectAgentCardTools(undefined)).toEqual([]);
    expect(projectAgentCardTools(null)).toEqual([]);
    expect(projectAgentCardTools('file_search')).toEqual([]);
    expect(projectAgentCardTools([{ name: Tools.file_search }, 7])).toEqual([]);
  });
});

describe('canReadFullAgent', () => {
  const user = { id: 'user-1', role: 'USER' } as IUser;
  const resourceId = 'agent-object-id';

  function deps(overrides: Partial<AgentReadScopeDeps> = {}): AgentReadScopeDeps {
    return {
      hasCapability: jest.fn().mockResolvedValue(false),
      checkPermission: jest.fn().mockResolvedValue(false),
      ...overrides,
    };
  }

  it('reads the full agent with EDIT on its ACL', async () => {
    const checkPermission = jest.fn().mockResolvedValue(true);

    await expect(canReadFullAgent(user, resourceId, deps({ checkPermission }))).resolves.toBe(true);
    expect(checkPermission).toHaveBeenCalledWith({
      userId: 'user-1',
      role: 'USER',
      resourceType: ResourceType.AGENT,
      resourceId,
      requiredPermission: PermissionBits.EDIT,
    });
  });

  it('reads the full agent with the agents capability, even without an ACL entry', async () => {
    const hasCapability = jest.fn().mockResolvedValue(true);

    await expect(canReadFullAgent(user, undefined, deps({ hasCapability }))).resolves.toBe(true);
    expect(hasCapability).toHaveBeenCalledWith(user, SystemCapabilities.MANAGE_AGENTS);
  });

  it('reads the card with VIEW only', async () => {
    await expect(canReadFullAgent(user, resourceId, deps())).resolves.toBe(false);
  });

  it('reads the card when the capability check fails and the ACL grants no EDIT', async () => {
    const hasCapability = jest.fn().mockRejectedValue(new Error('roles unavailable'));

    await expect(canReadFullAgent(user, resourceId, deps({ hasCapability }))).resolves.toBe(false);
  });

  it('reads the card when the ACL check fails, never the full agent', async () => {
    const checkPermission = jest.fn().mockRejectedValue(new Error('acl unavailable'));

    await expect(canReadFullAgent(user, resourceId, deps({ checkPermission }))).resolves.toBe(
      false,
    );
  });

  it('reads the card without a resolved ACL target when the capability is absent', async () => {
    const checkPermission = jest.fn().mockResolvedValue(true);

    await expect(canReadFullAgent(user, undefined, deps({ checkPermission }))).resolves.toBe(false);
    expect(checkPermission).not.toHaveBeenCalled();
  });
});

describe('projectAgentCardModelParameters', () => {
  it('keeps only the parameters the chat reads, each of its expected type', () => {
    const parameters = {
      useResponsesApi: true,
      maxContextTokens: 20000,
      model: 'gpt-5.4-mini',
      web_search: true,
      temperature: 0.2,
      max_tokens: 512,
      apiKey: 'secret-value',
      instructions: 'SYNTHETIC',
    };

    expect(projectAgentCardModelParameters(parameters)).toEqual({
      useResponsesApi: true,
      maxContextTokens: 20000,
      model: 'gpt-5.4-mini',
      web_search: true,
    });
  });

  it('drops values of the wrong type or shape', () => {
    expect(
      projectAgentCardModelParameters({
        useResponsesApi: 'yes',
        maxContextTokens: -1,
        model: '',
        web_search: 1,
      }),
    ).toEqual({});
    expect(projectAgentCardModelParameters({ maxContextTokens: Number.NaN })).toEqual({});
    expect(projectAgentCardModelParameters({ model: { name: 'x' } })).toEqual({});
  });

  it('returns an empty object for missing or malformed parameters', () => {
    expect(projectAgentCardModelParameters(undefined)).toEqual({});
    expect(projectAgentCardModelParameters(null)).toEqual({});
    expect(projectAgentCardModelParameters('gpt')).toEqual({});
    expect(projectAgentCardModelParameters([1, 2])).toEqual({});
  });
});
