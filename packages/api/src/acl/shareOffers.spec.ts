import { PrincipalType, ResourceType } from 'librechat-data-provider';
import type { ShareGrantPrincipalDeps } from './shareOffers';
import {
  startShareOfferRecovery,
  createShareOfferRecoveryPass,
  appendShareGrantPrincipals,
  createShareOffersDeploymentGate,
  createShareOffersDeploymentCheck,
} from './shareOffers';

const resourceId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const viewer = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const foreign = 'cccccccccccccccccccccccc';

function deps(): ShareGrantPrincipalDeps {
  return {
    listResourceShareGrants: jest.fn().mockResolvedValue([
      { offerId: 'o1', recipientId: viewer, permBits: 1, version: 1 },
      { offerId: 'o2', recipientId: foreign, permBits: 1, version: 1 },
    ]),
    listResourcePendingShareOffers: jest.fn().mockResolvedValue([]),
    findRoleById: jest.fn().mockResolvedValue(null),
    findUsers: jest.fn().mockResolvedValue([
      { _id: viewer, name: 'Viewer', tenantId: 'a' },
      { _id: foreign, name: 'Foreign', tenantId: 'b' },
    ]),
    findRoleByPermissions: jest.fn().mockResolvedValue({
      _id: 'r',
      accessRoleId: 'agent_viewer',
      resourceType: 'agent',
      permBits: 1,
    }),
  };
}

describe('appendShareGrantPrincipals', () => {
  it('returns the legacy principals untouched while offers are disabled', async () => {
    const d = deps();
    const principals = [{ type: PrincipalType.USER, id: viewer }];
    const result = await appendShareGrantPrincipals(d, {
      enabled: false,
      resourceType: ResourceType.AGENT,
      resourceId,
      principals,
    });
    expect(result).toBe(principals);
    expect(d.listResourceShareGrants).not.toHaveBeenCalled();
  });

  it('adds same-tenant recipients and marks existing ACL principals', async () => {
    const d = deps();
    const added = await appendShareGrantPrincipals(d, {
      enabled: true,
      resourceType: ResourceType.REMOTE_AGENT,
      resourceId,
      tenantId: 'a',
      principals: [],
    });
    expect(d.listResourceShareGrants).toHaveBeenCalledWith({
      resourceType: ResourceType.AGENT,
      resourceId,
      grantType: ResourceType.REMOTE_AGENT,
    });
    expect(added).toEqual([
      expect.objectContaining({
        id: viewer,
        accessRoleId: 'agent_viewer',
        shareOfferId: 'o1',
        shareOfferVersion: 1,
      }),
    ]);

    const merged = await appendShareGrantPrincipals(deps(), {
      enabled: true,
      resourceType: ResourceType.AGENT,
      resourceId,
      tenantId: 'a',
      principals: [{ type: PrincipalType.USER, id: viewer, accessRoleId: 'agent_editor' }],
    });
    expect(merged).toEqual([
      {
        type: PrincipalType.USER,
        id: viewer,
        accessRoleId: 'agent_editor',
        shareOfferId: 'o1',
        shareOfferVersion: 1,
      },
    ]);
  });
});

describe('createShareOffersDeploymentCheck', () => {
  const flag = (enabled: boolean) => ({ config: { shareOffers: { enabled } } });

  it('reads the base config once per TTL and sees a flip after it', async () => {
    let now = 1_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const getAppConfig = jest.fn().mockResolvedValueOnce(flag(true)).mockResolvedValue(flag(false));
    const check = createShareOffersDeploymentCheck(getAppConfig, 100);
    expect(await check()).toBe(true);
    expect(await check()).toBe(true);
    expect(getAppConfig).toHaveBeenCalledTimes(1);
    expect(getAppConfig).toHaveBeenCalledWith({ baseOnly: true });
    now += 101;
    expect(await check()).toBe(false);
    jest.restoreAllMocks();
  });

  it('does not keep a failed read', async () => {
    const getAppConfig = jest
      .fn()
      .mockRejectedValueOnce(new Error('yaml'))
      .mockResolvedValue(flag(true));
    const check = createShareOffersDeploymentCheck(getAppConfig);
    await expect(check()).rejects.toThrow('yaml');
    expect(await check()).toBe(true);
  });
});

describe('createShareOffersDeploymentGate', () => {
  it('skips the router while off, continues while on, and forwards a read failure', async () => {
    const run = async (isDeployed: () => Promise<boolean>) => {
      const next = jest.fn();
      await createShareOffersDeploymentGate(isDeployed)(
        {} as Parameters<ReturnType<typeof createShareOffersDeploymentGate>>[0],
        {} as Parameters<ReturnType<typeof createShareOffersDeploymentGate>>[1],
        next,
      );
      return next.mock.calls[0];
    };
    expect(await run(async () => false)).toEqual(['router']);
    expect(await run(async () => true)).toEqual([]);
    const error = new Error('down');
    expect(await run(() => Promise.reject(error))).toEqual([error]);
  });
});

describe('appendShareGrantPrincipals with pending offers', () => {
  it('lists a recipient still deciding, marked pending, with the role asked for', async () => {
    const d = deps();
    (d.listResourceShareGrants as jest.Mock).mockResolvedValue([]);
    (d.listResourcePendingShareOffers as jest.Mock).mockResolvedValue([
      {
        offerId: 'o3',
        recipientId: viewer,
        requestedRoleId: 'role-1',
        version: 2,
        status: 'deferred',
      },
    ]);
    (d.findRoleById as jest.Mock).mockResolvedValue({ _id: 'role-1', permBits: 3 });
    (d.findRoleByPermissions as jest.Mock).mockResolvedValue({
      _id: 'r3',
      accessRoleId: 'remoteAgent_editor',
      resourceType: 'remoteAgent',
      permBits: 3,
    });
    const listed = await appendShareGrantPrincipals(d, {
      enabled: true,
      resourceType: ResourceType.REMOTE_AGENT,
      resourceId,
      tenantId: 'a',
      principals: [],
    });
    expect(d.findRoleByPermissions).toHaveBeenCalledWith(ResourceType.REMOTE_AGENT, 3);
    expect(listed).toEqual([
      expect.objectContaining({
        id: viewer,
        accessRoleId: 'remoteAgent_editor',
        shareOfferId: 'o3',
        shareOfferVersion: 2,
        shareOfferStatus: 'deferred',
      }),
    ]);
  });

  it('keeps an already listed principal as it is when its offer is still pending', async () => {
    const d = deps();
    (d.listResourceShareGrants as jest.Mock).mockResolvedValue([]);
    (d.listResourcePendingShareOffers as jest.Mock).mockResolvedValue([
      {
        offerId: 'o4',
        recipientId: viewer,
        requestedRoleId: 'role-1',
        version: 0,
        status: 'pending',
      },
    ]);
    (d.findRoleById as jest.Mock).mockResolvedValue({ _id: 'role-1', permBits: 1 });
    const acl = { type: PrincipalType.USER, id: viewer, accessRoleId: 'agent_owner' };
    const listed = await appendShareGrantPrincipals(d, {
      enabled: true,
      resourceType: ResourceType.AGENT,
      resourceId,
      tenantId: 'a',
      principals: [acl],
    });
    expect(listed).toEqual([{ type: PrincipalType.USER, id: viewer, accessRoleId: 'agent_owner' }]);
  });
});

describe('share offer recovery', () => {
  const logger = () => ({ info: jest.fn(), error: jest.fn() });
  const on = async () => true;
  const off = async () => false;

  it('reads nothing while the flag is off or on a follower', async () => {
    const recoverAllShareOffers = jest.fn();
    const log = logger();
    await createShareOfferRecoveryPass({
      recoverAllShareOffers,
      isDeployed: off,
      isLeader: on,
      logger: log,
    })();
    await createShareOfferRecoveryPass({
      recoverAllShareOffers,
      isDeployed: on,
      isLeader: off,
      logger: log,
    })();
    expect(recoverAllShareOffers).not.toHaveBeenCalled();
  });

  it('recovers on the leader and logs a failure instead of throwing', async () => {
    const log = logger();
    const recoverAllShareOffers = jest
      .fn()
      .mockResolvedValueOnce(2)
      .mockRejectedValueOnce(new Error('db'));
    const pass = createShareOfferRecoveryPass({
      recoverAllShareOffers,
      isDeployed: on,
      isLeader: on,
      logger: log,
    });
    await pass();
    expect(recoverAllShareOffers).toHaveBeenCalledWith({ limit: 200 });
    expect(log.info).toHaveBeenCalledWith('[shareOffers] recovery reconciled 2 offers');
    await expect(pass()).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalledWith('[shareOffers] recovery failed', expect.any(Error));
  });

  it('skips a pass while the previous one is still running', async () => {
    let finish: (count: number) => void = () => undefined;
    const recoverAllShareOffers = jest.fn(
      () => new Promise<number>((resolve) => (finish = resolve)),
    );
    const pass = createShareOfferRecoveryPass({
      recoverAllShareOffers,
      isDeployed: on,
      isLeader: on,
      logger: logger(),
    });
    const first = pass();
    await pass();
    await new Promise((resolve) => setImmediate(resolve));
    finish(0);
    await first;
    expect(recoverAllShareOffers).toHaveBeenCalledTimes(1);
  });

  describe('schedule', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('runs at startup and again on every interval, so a later leader repairs too', async () => {
      const recoverAllShareOffers = jest.fn().mockResolvedValue(0);
      /** Not the leader at boot: the lease of the process that died has not expired yet. */
      const isLeader = jest.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
      const interval = startShareOfferRecovery(
        { config: { shareOffers: { enabled: true, recoveryIntervalMinutes: 5 } } },
        { recoverAllShareOffers, isDeployed: on, isLeader, logger: logger() },
      );
      await jest.advanceTimersByTimeAsync(0);
      expect(recoverAllShareOffers).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(5 * 60_000);
      expect(recoverAllShareOffers).toHaveBeenCalledTimes(1);
      clearInterval(interval);
    });

    it('defaults to a pass every 15 minutes', async () => {
      const recoverAllShareOffers = jest.fn().mockResolvedValue(0);
      const interval = startShareOfferRecovery(undefined, {
        recoverAllShareOffers,
        isDeployed: on,
        isLeader: on,
        logger: logger(),
      });
      await jest.advanceTimersByTimeAsync(14 * 60_000);
      expect(recoverAllShareOffers).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(60_000);
      expect(recoverAllShareOffers).toHaveBeenCalledTimes(2);
      clearInterval(interval);
    });
  });
});
