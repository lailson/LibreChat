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

  it.each([ResourceType.AGENT, ResourceType.REMOTE_AGENT, ResourceType.PROMPTGROUP])(
    'rejects direct grants for every principal on %s',
    (resourceType) => {
      for (const type of Object.values(PrincipalType)) {
        const { res, next } = run(true, resourceType, { updated: [{ type }] });
        expect(res.status).toHaveBeenCalledWith(403);
        expect(next).not.toHaveBeenCalled();
      }
      expect(run(true, resourceType, { public: true }).res.status).toHaveBeenCalledWith(403);
    },
  );

  it('preserves legacy updates when disabled', () => {
    expect(
      run(false, ResourceType.AGENT, { updated: [{ type: PrincipalType.USER }] }).next,
    ).toHaveBeenCalledTimes(1);
  });

  it('rejects revocations and allows unrelated resources', () => {
    expect(
      run(true, ResourceType.AGENT, { removed: [{ type: PrincipalType.USER }] }).res.status,
    ).toHaveBeenCalledWith(403);
    expect(
      run(true, ResourceType.SHARED_LINK, { updated: [{ type: PrincipalType.USER }] }).next,
    ).toHaveBeenCalledTimes(1);
  });
});
