import { PrincipalType, ResourceType } from 'librechat-data-provider';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import { enforceShareOfferPolicy } from './sharePolicy';

describe('share offer policy', () => {
  const run = (enabled: boolean, resourceType: ResourceType, body: object) => {
    const next = jest.fn();
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const req = {
      config: { config: { shareOffers: { enabled } } },
      params: { resourceType },
      body,
    };
    enforceShareOfferPolicy(req as ServerRequest, res as unknown as Response, next);
    return { next, res };
  };

  it.each([ResourceType.AGENT, ResourceType.PROMPTGROUP])(
    'rejects user principal mutations on %s while offers are enabled',
    (resourceType) => {
      expect(
        run(true, resourceType, { updated: [{ type: PrincipalType.USER }] }).res.status,
      ).toHaveBeenCalledWith(403);
      expect(
        run(true, resourceType, {
          updated: [{ type: PrincipalType.GROUP }, { type: PrincipalType.USER }],
        }).res.status,
      ).toHaveBeenCalledWith(403);
      expect(run(true, resourceType, { public: true }).res.status).toHaveBeenCalledWith(403);
      expect(
        run(true, resourceType, { publicAccessRoleId: 'agent_viewer' }).res.status,
      ).toHaveBeenCalledWith(403);
    },
  );

  it.each([ResourceType.AGENT, ResourceType.PROMPTGROUP])(
    'lets group-only mutations through on %s while offers are enabled',
    (resourceType) => {
      expect(
        run(true, resourceType, { updated: [{ type: PrincipalType.GROUP, id: 'g1' }] }).next,
      ).toHaveBeenCalledTimes(1);
      expect(
        run(true, resourceType, {
          updated: [{ type: PrincipalType.GROUP, id: 'g1' }],
          removed: [{ type: PrincipalType.GROUP, id: 'g2' }],
        }).next,
      ).toHaveBeenCalledTimes(1);
      expect(run(true, resourceType, { updated: [], removed: [] }).next).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects user mutations on remote agents, which are shared through their agent offer', () => {
    expect(
      run(true, ResourceType.REMOTE_AGENT, { updated: [{ type: PrincipalType.USER }] }).res.status,
    ).toHaveBeenCalledWith(403);
    expect(run(true, ResourceType.REMOTE_AGENT, { public: true }).res.status).toHaveBeenCalledWith(
      403,
    );
    expect(
      run(true, ResourceType.REMOTE_AGENT, { removed: [{ type: PrincipalType.GROUP }] }).next,
    ).toHaveBeenCalledTimes(1);
  });

  it.each([ResourceType.AGENT, ResourceType.REMOTE_AGENT, ResourceType.PROMPTGROUP])(
    'allows revoking legacy grants on %s without an offer',
    (resourceType) => {
      for (const body of [
        { removed: [{ type: PrincipalType.USER, id: 'former-user' }] },
        { removed: [{ type: PrincipalType.PUBLIC }] },
        { public: false },
        { public: false, publicAccessRoleId: 'agent_viewer' },
      ]) {
        expect(run(true, resourceType, body).next).toHaveBeenCalledTimes(1);
      }
      expect(
        run(true, resourceType, {
          removed: [{ type: PrincipalType.USER }],
          updated: [{ type: PrincipalType.USER }],
        }).res.status,
      ).toHaveBeenCalledWith(403);
    },
  );

  it.each([1, 0, 'true', 'false', {}, [], null])('rejects non-boolean public=%j', (value) => {
    const { res, next } = run(true, ResourceType.AGENT, { public: value });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(next).not.toHaveBeenCalled();
  });

  it('preserves legacy updates when disabled', () => {
    expect(
      run(false, ResourceType.AGENT, { updated: [{ type: PrincipalType.USER }] }).next,
    ).toHaveBeenCalledTimes(1);
  });

  it('allows unrelated resources', () => {
    expect(
      run(true, ResourceType.SHARED_LINK, { updated: [{ type: PrincipalType.USER }] }).next,
    ).toHaveBeenCalledTimes(1);
  });
});
