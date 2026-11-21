import { logger } from '@librechat/data-schemas';
import {
  Tools,
  SystemRoles,
  Permissions,
  EToolResources,
  PermissionTypes,
} from 'librechat-data-provider';
import type { Request as ServerRequest } from 'express';
import type { IRole } from '@librechat/data-schemas';
import {
  toolRolePermissions,
  checkToolRolePermission,
  resolveToolRolePermissions,
  toolResourceRolePermissions,
  assistantToolRolePermissions,
  resolveToolRoleGrants,
  resolveAssistantToolPermissions,
  checkToolResourceUploadPermission,
} from './rolePermissions';

const buildRole = (overrides: Record<string, unknown> = {}) =>
  ({
    name: 'USER',
    permissions: {
      [PermissionTypes.FILE_SEARCH]: { [Permissions.USE]: true },
      [PermissionTypes.RUN_CODE]: { [Permissions.USE]: true },
      [PermissionTypes.WEB_SEARCH]: { [Permissions.USE]: true },
      ...overrides,
    },
  }) as unknown as IRole;

const buildReq = () => ({ user: { id: 'user_1', role: 'USER' } }) as unknown as ServerRequest;

describe('tool role permission maps', () => {
  it('covers every role-gated agent tool', () => {
    expect(toolRolePermissions[Tools.file_search]).toBe(PermissionTypes.FILE_SEARCH);
    expect(toolRolePermissions[Tools.execute_code]).toBe(PermissionTypes.RUN_CODE);
    expect(toolRolePermissions[Tools.web_search]).toBe(PermissionTypes.WEB_SEARCH);
  });

  /** The Assistants builder uploads under `code_interpreter`, not `execute_code`,
   *  so leaving it out reopens the upload half of the RUN_CODE door. */
  it('maps every code-bearing tool resource to RUN_CODE', () => {
    expect(toolResourceRolePermissions[EToolResources.execute_code]).toBe(PermissionTypes.RUN_CODE);
    expect(toolResourceRolePermissions[EToolResources.code_interpreter]).toBe(
      PermissionTypes.RUN_CODE,
    );
    expect(toolResourceRolePermissions[EToolResources.file_search]).toBe(
      PermissionTypes.FILE_SEARCH,
    );
  });

  /** The v1 builder submits `retrieval` for the same capability v2 calls
   *  `file_search`; missing it leaves legacy assistants ungated. */
  it('maps native assistant tool types, both spellings of file search', () => {
    expect(assistantToolRolePermissions['code_interpreter']).toBe(PermissionTypes.RUN_CODE);
    expect(assistantToolRolePermissions['file_search']).toBe(PermissionTypes.FILE_SEARCH);
    expect(assistantToolRolePermissions['retrieval']).toBe(PermissionTypes.FILE_SEARCH);
  });
});

describe('checkToolRolePermission', () => {
  it('grants when the role carries the permission', async () => {
    const getRoleByName = jest.fn().mockResolvedValue(buildRole());

    await expect(
      checkToolRolePermission({
        req: buildReq(),
        user: buildReq().user as never,
        permissionType: PermissionTypes.RUN_CODE,
        getRoleByName,
      }),
    ).resolves.toBe(true);
  });

  it('denies when the role withholds it', async () => {
    const getRoleByName = jest
      .fn()
      .mockResolvedValue(buildRole({ [PermissionTypes.RUN_CODE]: { [Permissions.USE]: false } }));

    await expect(
      checkToolRolePermission({
        req: buildReq(),
        user: buildReq().user as never,
        permissionType: PermissionTypes.RUN_CODE,
        getRoleByName,
      }),
    ).resolves.toBe(false);
  });

  it('warns on a denial by default', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    const getRoleByName = jest
      .fn()
      .mockResolvedValue(buildRole({ [PermissionTypes.RUN_CODE]: { [Permissions.USE]: false } }));

    try {
      await checkToolRolePermission({
        req: buildReq(),
        user: buildReq().user as never,
        permissionType: PermissionTypes.RUN_CODE,
        getRoleByName,
      });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('[toolRolePermissions][RUN_CODE] Forbidden'),
      );
    } finally {
      warn.mockRestore();
    }
  });

  /** No user is a broken caller, not a routine denial: it warns even from a quiet check. */
  it('warns on a denial without a user even at debug', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    const debug = jest.spyOn(logger, 'debug').mockImplementation(() => logger);

    try {
      await expect(
        checkToolRolePermission({
          user: undefined,
          permissionType: PermissionTypes.RUN_CODE,
          getRoleByName: jest.fn(),
          context: 'initializeClient',
          denialLogLevel: 'debug',
        }),
      ).resolves.toBe(false);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('[initializeClient][RUN_CODE] Forbidden'),
      );
      expect(debug).not.toHaveBeenCalledWith(expect.stringContaining('Forbidden'));
    } finally {
      warn.mockRestore();
      debug.mockRestore();
    }
  });

  /** Default: a denial blocks the operation, so an unreachable role store must
   *  deny rather than let the request through. */
  it('fails closed when the role lookup throws', async () => {
    const getRoleByName = jest.fn().mockRejectedValue(new Error('unreachable'));

    await expect(
      checkToolRolePermission({
        req: buildReq(),
        user: buildReq().user as never,
        permissionType: PermissionTypes.FILE_SEARCH,
        getRoleByName,
      }),
    ).resolves.toBe(false);
  });

  it('rethrows for callers that mutate rather than block', async () => {
    const getRoleByName = jest.fn().mockRejectedValue(new Error('unreachable'));

    await expect(
      checkToolRolePermission({
        req: buildReq(),
        user: buildReq().user as never,
        permissionType: PermissionTypes.FILE_SEARCH,
        getRoleByName,
        throwOnError: true,
      }),
    ).rejects.toThrow('unreachable');
  });

  it('fails closed without a user', async () => {
    const getRoleByName = jest.fn().mockResolvedValue(buildRole());

    await expect(
      checkToolRolePermission({
        permissionType: PermissionTypes.FILE_SEARCH,
        getRoleByName,
      }),
    ).resolves.toBe(false);
    expect(getRoleByName).not.toHaveBeenCalled();
  });
});

describe('resolveToolRolePermissions', () => {
  it('passes tools that carry no role permission', async () => {
    const getRoleByName = jest.fn().mockResolvedValue(buildRole());
    const canUse = await resolveToolRolePermissions({
      req: buildReq(),
      tools: ['calculator'],
      getRoleByName,
    });

    expect(canUse('calculator')).toBe(true);
    expect(getRoleByName).not.toHaveBeenCalled();
  });

  it('denies only the tool whose grant is missing', async () => {
    const getRoleByName = jest
      .fn()
      .mockResolvedValue(buildRole({ [PermissionTypes.RUN_CODE]: { [Permissions.USE]: false } }));
    const canUse = await resolveToolRolePermissions({
      req: buildReq(),
      tools: [Tools.file_search, Tools.execute_code],
      getRoleByName,
    });

    expect(canUse(Tools.file_search)).toBe(true);
    expect(canUse(Tools.execute_code)).toBe(false);
  });

  /** Two gated tools on one request must not cost two role reads. */
  it('reads the role once per request', async () => {
    const getRoleByName = jest.fn().mockResolvedValue(buildRole());
    await resolveToolRolePermissions({
      req: buildReq(),
      tools: [Tools.file_search, Tools.execute_code],
      getRoleByName,
    });

    expect(getRoleByName).toHaveBeenCalledTimes(1);
  });

  it('skips tools the caller marks ineligible', async () => {
    const getRoleByName = jest.fn().mockResolvedValue(buildRole());
    const canUse = await resolveToolRolePermissions({
      req: buildReq(),
      tools: [Tools.file_search],
      getRoleByName,
      isEligible: () => false,
    });

    expect(getRoleByName).not.toHaveBeenCalled();
    expect(canUse(Tools.file_search)).toBe(true);
  });
});

describe('checkToolResourceUploadPermission', () => {
  it('allows a resource that carries no role permission', async () => {
    const getRoleByName = jest.fn().mockResolvedValue(buildRole());

    await expect(
      checkToolResourceUploadPermission({
        req: buildReq(),
        toolResource: EToolResources.context,
        getRoleByName,
      }),
    ).resolves.toBe(true);
    expect(getRoleByName).not.toHaveBeenCalled();
  });

  it('allows an upload with no tool resource at all', async () => {
    const getRoleByName = jest.fn().mockResolvedValue(buildRole());

    await expect(
      checkToolResourceUploadPermission({ req: buildReq(), getRoleByName }),
    ).resolves.toBe(true);
  });

  /** The Code Files UI posts images under `execute_code` through a separate
   *  handler, so both upload routes have to reach the same verdict. */
  it('denies a code-bearing upload when RUN_CODE is withheld', async () => {
    const getRoleByName = jest
      .fn()
      .mockResolvedValue(buildRole({ [PermissionTypes.RUN_CODE]: { [Permissions.USE]: false } }));

    await expect(
      checkToolResourceUploadPermission({
        req: buildReq(),
        toolResource: EToolResources.execute_code,
        getRoleByName,
      }),
    ).resolves.toBe(false);
    await expect(
      checkToolResourceUploadPermission({
        req: buildReq(),
        toolResource: EToolResources.code_interpreter,
        getRoleByName,
      }),
    ).resolves.toBe(false);
  });
});

describe('checkToolResourceUploadPermission with chatFileSearch', () => {
  const chatFileSearch = (agent_id?: string) => ({
    metadata: { endpoint: 'agents', agent_id, message_file: true },
    toolResource: EToolResources.file_search,
    interfaceConfig: { chatFileSearch: false },
  });

  it('throws the 403 user-facing refusal before any role read', async () => {
    const getRoleByName = jest.fn().mockResolvedValue(buildRole());

    await expect(
      checkToolResourceUploadPermission({
        req: buildReq(),
        toolResource: EToolResources.file_search,
        getRoleByName,
        chatFileSearch: chatFileSearch(),
      }),
    ).rejects.toMatchObject({ userErrorStatusCode: 403 });
    expect(getRoleByName).not.toHaveBeenCalled();
  });

  it('falls through to the role check when the rule allows', async () => {
    const getRoleByName = jest
      .fn()
      .mockResolvedValue(
        buildRole({ [PermissionTypes.FILE_SEARCH]: { [Permissions.USE]: false } }),
      );

    await expect(
      checkToolResourceUploadPermission({
        req: buildReq(),
        toolResource: EToolResources.file_search,
        getRoleByName,
        chatFileSearch: { ...chatFileSearch('agent_x'), agent: { tools: ['file_search'] } },
      }),
    ).resolves.toBe(false);
  });
});

describe('resolveAssistantToolPermissions', () => {
  it('keeps native tools the role grants', async () => {
    const getRoleByName = jest.fn().mockResolvedValue(buildRole());
    const permitted = await resolveAssistantToolPermissions({
      req: buildReq(),
      tools: [{ type: 'code_interpreter' }, { type: 'file_search' }],
      getRoleByName,
    });

    expect(permitted({ type: 'code_interpreter' })).toBe(true);
    expect(permitted({ type: 'file_search' })).toBe(true);
  });

  it('drops only the native tool whose grant is missing', async () => {
    const getRoleByName = jest
      .fn()
      .mockResolvedValue(buildRole({ [PermissionTypes.RUN_CODE]: { [Permissions.USE]: false } }));
    const permitted = await resolveAssistantToolPermissions({
      req: buildReq(),
      tools: [{ type: 'code_interpreter' }, { type: 'file_search' }],
      getRoleByName,
    });

    expect(permitted({ type: 'code_interpreter' })).toBe(false);
    expect(permitted({ type: 'file_search' })).toBe(true);
  });

  it('drops legacy v1 retrieval when FILE_SEARCH is withheld', async () => {
    const getRoleByName = jest
      .fn()
      .mockResolvedValue(
        buildRole({ [PermissionTypes.FILE_SEARCH]: { [Permissions.USE]: false } }),
      );
    const permitted = await resolveAssistantToolPermissions({
      req: buildReq(),
      tools: [{ type: 'retrieval' }],
      getRoleByName,
    });

    expect(permitted({ type: 'retrieval' })).toBe(false);
  });

  /** A denial here filters a payload the writers then persist, so an outage
   *  must abort the write rather than read as "not permitted" — otherwise a
   *  transient role-database failure permanently strips an assistant's tools. */
  it('propagates a failed role lookup instead of reporting a denial', async () => {
    const getRoleByName = jest.fn().mockRejectedValue(new Error('role store unreachable'));

    await expect(
      resolveAssistantToolPermissions({
        req: buildReq(),
        tools: [{ type: 'code_interpreter' }],
        getRoleByName,
      }),
    ).rejects.toThrow('role store unreachable');
  });

  it('never drops function tools, which carry no native grant', async () => {
    const getRoleByName = jest
      .fn()
      .mockResolvedValue(buildRole({ [PermissionTypes.RUN_CODE]: { [Permissions.USE]: false } }));
    const permitted = await resolveAssistantToolPermissions({
      req: buildReq(),
      tools: [{ type: 'code_interpreter' }],
      getRoleByName,
    });

    expect(permitted({ type: 'function' })).toBe(true);
    expect(permitted('calculator')).toBe(true);
    expect(permitted(undefined)).toBe(true);
  });
});

describe('resolveToolRoleGrants', () => {
  /** Task #404: a tenant pilots the code interpreter on a custom role (granted in the
   *  admin panel) while USER stays without it. The gate must read the caller's own role
   *  document, not fall back to a system role. Each role answers differently, so reading
   *  the wrong document changes the result. */
  it('grants RUN_CODE from a custom role document and withholds it from USER', async () => {
    const customRole = 'Coordenador';
    const roles: Record<string, IRole> = {
      [customRole]: buildRole({ name: customRole }),
      [SystemRoles.USER]: buildRole({ [PermissionTypes.RUN_CODE]: { [Permissions.USE]: false } }),
      [SystemRoles.ADMIN]: buildRole({
        name: SystemRoles.ADMIN,
        [PermissionTypes.FILE_SEARCH]: { [Permissions.USE]: false },
      }),
    };
    const getRoleByName = jest.fn(async (name: string) => roles[name] ?? null);
    const customReq = { user: { id: 'user_2', role: customRole } } as unknown as ServerRequest;

    await expect(resolveToolRoleGrants({ req: customReq, getRoleByName })).resolves.toEqual({
      runCode: true,
      fileSearch: true,
      webSearch: true,
    });
    await expect(resolveToolRoleGrants({ req: buildReq(), getRoleByName })).resolves.toEqual({
      runCode: false,
      fileSearch: true,
      webSearch: true,
    });
    expect(getRoleByName).toHaveBeenCalledTimes(2);
    expect(getRoleByName.mock.calls[0][0]).toBe(customRole);
    expect(getRoleByName.mock.calls[1][0]).toBe(SystemRoles.USER);
  });

  it('reports all three grants from one role read', async () => {
    const getRoleByName = jest.fn().mockResolvedValue(buildRole());

    await expect(resolveToolRoleGrants({ req: buildReq(), getRoleByName })).resolves.toEqual({
      runCode: true,
      fileSearch: true,
      webSearch: true,
    });
    expect(getRoleByName).toHaveBeenCalledTimes(1);
  });

  it('reports each grant independently', async () => {
    const getRoleByName = jest
      .fn()
      .mockResolvedValue(buildRole({ [PermissionTypes.RUN_CODE]: { [Permissions.USE]: false } }));

    await expect(resolveToolRoleGrants({ req: buildReq(), getRoleByName })).resolves.toEqual({
      runCode: false,
      fileSearch: true,
      webSearch: true,
    });
  });

  it('denies web search independently of the other two grants', async () => {
    const getRoleByName = jest
      .fn()
      .mockResolvedValue(buildRole({ [PermissionTypes.WEB_SEARCH]: { [Permissions.USE]: false } }));

    await expect(resolveToolRoleGrants({ req: buildReq(), getRoleByName })).resolves.toEqual({
      runCode: true,
      fileSearch: true,
      webSearch: false,
    });
  });

  /** The whole point of centralizing: several gates on one request must not
   *  each pay their own role lookup. */
  it('memoizes on the request across repeat callers', async () => {
    const getRoleByName = jest.fn().mockResolvedValue(buildRole());
    const req = buildReq();

    const [first, second] = await Promise.all([
      resolveToolRoleGrants({ req, getRoleByName }),
      resolveToolRoleGrants({ req, getRoleByName }),
    ]);
    await resolveToolRoleGrants({ req, getRoleByName });

    expect(first).toBe(second);
    expect(getRoleByName).toHaveBeenCalledTimes(1);
  });

  /** A chat turn resolves all three grants up front, whether or not it uses the tools;
   *  a gate that later refuses a requested tool on the same request must still warn. */
  it('keeps the up-front check quiet without silencing a later gate on the same request', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    const debug = jest.spyOn(logger, 'debug').mockImplementation(() => logger);
    const getRoleByName = jest
      .fn()
      .mockResolvedValue(buildRole({ [PermissionTypes.WEB_SEARCH]: { [Permissions.USE]: false } }));
    const quiet = { getRoleByName, context: 'turnStart', denialLogLevel: 'debug' as const };
    const denied = { runCode: true, fileSearch: true, webSearch: false };

    try {
      /** An earlier turn already spent this check's one warning. */
      await resolveToolRoleGrants({ req: buildReq(), ...quiet });
      warn.mockClear();
      debug.mockClear();

      const req = buildReq();
      await expect(resolveToolRoleGrants({ req, ...quiet })).resolves.toEqual(denied);
      expect(warn).not.toHaveBeenCalled();
      expect(debug).toHaveBeenCalledWith(
        expect.stringContaining('[turnStart][WEB_SEARCH] Forbidden'),
      );

      await expect(
        resolveToolRoleGrants({ req, getRoleByName, context: 'initializeAgent' }),
      ).resolves.toEqual(denied);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('[initializeAgent][WEB_SEARCH] Forbidden'),
      );
      /** Both requests read the role once each; the gate reused the request's checks. */
      expect(getRoleByName).toHaveBeenCalledTimes(2);

      await resolveToolRoleGrants({ req, getRoleByName, context: 'initializeAgent' });
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
      debug.mockRestore();
    }
  });

  /** A log kept at info must still show that the quiet check denies something:
   *  without it, an agent that reaches the sandbox only through skills leaves no trace. */
  it('warns once per process for each quiet check and permission, then logs at debug', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    const debug = jest.spyOn(logger, 'debug').mockImplementation(() => logger);
    const getRoleByName = jest
      .fn()
      .mockResolvedValue(buildRole({ [PermissionTypes.RUN_CODE]: { [Permissions.USE]: false } }));
    const quiet = { getRoleByName, context: 'onceCheck', denialLogLevel: 'debug' as const };

    try {
      await resolveToolRoleGrants({ req: buildReq(), ...quiet });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/^\[onceCheck\]\[RUN_CODE\] Forbidden.*first in this process/),
      );

      await resolveToolRoleGrants({ req: buildReq(), ...quiet });
      await resolveToolRoleGrants({ req: buildReq(), ...quiet });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(debug).toHaveBeenCalledTimes(2);
      expect(debug).toHaveBeenCalledWith(
        expect.stringContaining('[onceCheck][RUN_CODE] Forbidden'),
      );
    } finally {
      warn.mockRestore();
      debug.mockRestore();
    }
  });

  /** The memory agent resolves after the initializer on the same request; sharing its
   *  memo would log nothing under the memory agent's own prefix. */
  it('logs each quiet caller under its own prefix on the same request', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    const debug = jest.spyOn(logger, 'debug').mockImplementation(() => logger);
    const getRoleByName = jest
      .fn()
      .mockResolvedValue(buildRole({ [PermissionTypes.RUN_CODE]: { [Permissions.USE]: false } }));
    const req = buildReq();

    try {
      await resolveToolRoleGrants({
        req,
        getRoleByName,
        context: 'prefixClient',
        denialLogLevel: 'debug',
      });
      await resolveToolRoleGrants({
        req,
        getRoleByName,
        context: 'prefixMemory',
        denialLogLevel: 'debug',
      });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('[prefixClient][RUN_CODE] Forbidden'),
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('[prefixMemory][RUN_CODE] Forbidden'),
      );
      expect(getRoleByName).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
      debug.mockRestore();
    }
  });

  it('warns on a denial by default', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    const getRoleByName = jest
      .fn()
      .mockResolvedValue(buildRole({ [PermissionTypes.RUN_CODE]: { [Permissions.USE]: false } }));

    try {
      await resolveToolRoleGrants({ req: buildReq(), getRoleByName });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('[toolRoleGrants][RUN_CODE] Forbidden'),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('warns when there is no user to resolve, even from the quiet check', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);

    try {
      await expect(
        resolveToolRoleGrants({ getRoleByName: jest.fn(), denialLogLevel: 'debug' }),
      ).resolves.toEqual({ runCode: false, fileSearch: false, webSearch: false });
      expect(warn).toHaveBeenCalledTimes(3);
    } finally {
      warn.mockRestore();
    }
  });

  it('fails all three grants closed when the role lookup throws', async () => {
    const getRoleByName = jest.fn().mockRejectedValue(new Error('unreachable'));

    await expect(resolveToolRoleGrants({ req: buildReq(), getRoleByName })).resolves.toEqual({
      runCode: false,
      fileSearch: false,
      webSearch: false,
    });
  });
});
