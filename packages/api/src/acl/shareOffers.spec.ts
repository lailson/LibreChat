import { PrincipalType, ResourceType } from 'librechat-data-provider';
import type { ShareGrantPrincipalDeps } from './shareOffers';
import {
  startShareOfferRecovery,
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
      { offerId: 'o1', recipientId: viewer, permBits: 1 },
      { offerId: 'o2', recipientId: foreign, permBits: 1 },
    ]),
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
      expect.objectContaining({ id: viewer, accessRoleId: 'agent_viewer', shareOfferId: 'o1' }),
    ]);

    const merged = await appendShareGrantPrincipals(deps(), {
      enabled: true,
      resourceType: ResourceType.AGENT,
      resourceId,
      tenantId: 'a',
      principals: [{ type: PrincipalType.USER, id: viewer, accessRoleId: 'agent_editor' }],
    });
    expect(merged).toEqual([
      { type: PrincipalType.USER, id: viewer, accessRoleId: 'agent_editor', shareOfferId: 'o1' },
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

describe('startShareOfferRecovery', () => {
  const logger = () => ({ info: jest.fn(), error: jest.fn() });
  const isLeader = async () => true;

  it('reads nothing while the flag is off', async () => {
    const recoverAllShareOffers = jest.fn();
    await startShareOfferRecovery(
      { config: { shareOffers: { enabled: false } } },
      { recoverAllShareOffers, isLeader, logger: logger() },
    );
    expect(recoverAllShareOffers).not.toHaveBeenCalled();
  });

  it('leaves the pass to the leader', async () => {
    const recoverAllShareOffers = jest.fn();
    await startShareOfferRecovery(
      { config: { shareOffers: { enabled: true } } },
      { recoverAllShareOffers, isLeader: async () => false, logger: logger() },
    );
    expect(recoverAllShareOffers).not.toHaveBeenCalled();
  });

  it('recovers while on and logs a failure instead of throwing', async () => {
    const log = logger();
    const recoverAllShareOffers = jest
      .fn()
      .mockResolvedValueOnce(2)
      .mockRejectedValueOnce(new Error('db'));
    const on = { config: { shareOffers: { enabled: true } } };
    await startShareOfferRecovery(on, { recoverAllShareOffers, isLeader, logger: log });
    expect(recoverAllShareOffers).toHaveBeenCalledWith({ limit: 200 });
    expect(log.info).toHaveBeenCalledWith('[shareOffers] startup recovery reconciled 2 offers');
    await expect(
      startShareOfferRecovery(on, { recoverAllShareOffers, isLeader, logger: log }),
    ).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalledWith(
      '[shareOffers] startup recovery failed',
      expect.any(Error),
    );
  });
});
