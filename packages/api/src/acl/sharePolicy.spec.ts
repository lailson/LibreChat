import { PrincipalType, ResourceType, SystemRoles } from 'librechat-data-provider';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import { enforceShareOfferPolicy } from './sharePolicy';

describe('share offer policy', () => {
  const run = (
    enabled: boolean,
    resourceType: ResourceType,
    body: object,
    role: string = SystemRoles.USER,
  ) => {
    const next = jest.fn();
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const req = {
      config: { config: { shareOffers: { enabled } } },
      params: { resourceType },
      user: { id: 'caller', role },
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

  describe('public sharing while offers are enabled is for admins only', () => {
    const types = [ResourceType.AGENT, ResourceType.REMOTE_AGENT, ResourceType.PROMPTGROUP];
    const publish = { public: true, publicAccessRoleId: 'agent_viewer' };

    it.each(types)('rejects a user making %s public with a stable code', (resourceType) => {
      const { res, next } = run(true, resourceType, publish);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'PUBLIC_SHARE_ADMIN_ONLY' }),
      );
      expect(next).not.toHaveBeenCalled();
    });

    it.each(types)('rejects a user changing the public role on %s', (resourceType) => {
      expect(
        run(true, resourceType, { publicAccessRoleId: 'agent_editor' }).res.status,
      ).toHaveBeenCalledWith(403);
    });

    it.each(types)('lets an admin make %s public', (resourceType) => {
      const { res, next } = run(true, resourceType, publish, SystemRoles.ADMIN);
      expect(next).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
    });

    it.each(types)('lets an admin unpublish %s', (resourceType) => {
      expect(
        run(true, resourceType, { public: false }, SystemRoles.ADMIN).next,
      ).toHaveBeenCalledTimes(1);
    });

    it('lets an admin publish alongside group changes, but not alongside user grants', () => {
      expect(
        run(
          true,
          ResourceType.AGENT,
          { ...publish, updated: [{ type: PrincipalType.GROUP, id: 'g1' }], removed: [] },
          SystemRoles.ADMIN,
        ).next,
      ).toHaveBeenCalledTimes(1);
      const { res, next } = run(
        true,
        ResourceType.AGENT,
        { ...publish, updated: [{ type: PrincipalType.USER, id: 'u1' }] },
        SystemRoles.ADMIN,
      );
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'SHARE_OFFER_REQUIRED' }),
      );
      expect(next).not.toHaveBeenCalled();
    });

    it('still validates the public flag for an admin', () => {
      expect(
        run(true, ResourceType.AGENT, { public: 'true' }, SystemRoles.ADMIN).res.status,
      ).toHaveBeenCalledWith(400);
    });

    it('leaves public sharing to the legacy checks when offers are off', () => {
      expect(run(false, ResourceType.AGENT, publish).next).toHaveBeenCalledTimes(1);
      expect(run(false, ResourceType.AGENT, publish, SystemRoles.ADMIN).next).toHaveBeenCalledTimes(
        1,
      );
    });
  });

  describe('public sharing covers every catalog resource, not only offer types', () => {
    const catalog = [
      ResourceType.AGENT,
      ResourceType.REMOTE_AGENT,
      ResourceType.PROMPTGROUP,
      ResourceType.MCPSERVER,
      ResourceType.SKILL,
    ];
    const batchPublic = { updated: [{ type: PrincipalType.PUBLIC, id: null, accessRoleId: 'x' }] };
    const forms: Array<[string, object]> = [
      ['publishing', { public: true, publicAccessRoleId: 'viewer' }],
      ['changing the public role', { publicAccessRoleId: 'editor' }],
      ['granting public in a batch', batchPublic],
    ];

    describe.each(catalog)('%s', (resourceType) => {
      it.each(forms)('refuses a user %s with PUBLIC_SHARE_ADMIN_ONLY', (_label, body) => {
        const { res, next } = run(true, resourceType, body);
        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith(
          expect.objectContaining({ error: 'PUBLIC_SHARE_ADMIN_ONLY' }),
        );
        expect(next).not.toHaveBeenCalled();
      });

      it.each(forms)('lets an admin go on %s', (_label, body) => {
        const { res, next } = run(true, resourceType, body, SystemRoles.ADMIN);
        expect(next).toHaveBeenCalledTimes(1);
        expect(res.status).not.toHaveBeenCalled();
      });

      it('lets a user unpublish', () => {
        for (const body of [{ public: false }, { removed: [{ type: PrincipalType.PUBLIC }] }]) {
          expect(run(true, resourceType, body).next).toHaveBeenCalledTimes(1);
        }
      });

      it.each(forms)('leaves a user free on %s when offers are off', (_label, body) => {
        expect(run(false, resourceType, body).next).toHaveBeenCalledTimes(1);
      });
    });

    it.each([ResourceType.MCPSERVER, ResourceType.SKILL])(
      'keeps direct user and group grants on %s, which have no offers',
      (resourceType) => {
        expect(
          run(true, resourceType, {
            updated: [{ type: PrincipalType.USER, id: 'u1' }, { type: PrincipalType.GROUP }],
          }).next,
        ).toHaveBeenCalledTimes(1);
      },
    );

    it('still requires an offer for a user grant batched with an admin public grant', () => {
      const { res } = run(
        true,
        ResourceType.AGENT,
        { updated: [...batchPublic.updated, { type: PrincipalType.USER, id: 'u1' }] },
        SystemRoles.ADMIN,
      );
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'SHARE_OFFER_REQUIRED' }),
      );
    });

    it.each([SystemRoles.USER, SystemRoles.ADMIN])(
      'requires an offer for a whole-role grant on agents, even from %s',
      (role) => {
        for (const resourceType of [
          ResourceType.AGENT,
          ResourceType.REMOTE_AGENT,
          ResourceType.PROMPTGROUP,
        ]) {
          const { res } = run(
            true,
            resourceType,
            { updated: [{ type: PrincipalType.ROLE, id: SystemRoles.USER }] },
            role,
          );
          expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({ error: 'SHARE_OFFER_REQUIRED' }),
          );
        }
      },
    );

    describe.each([ResourceType.MCPSERVER, ResourceType.SKILL])(
      'a whole-role grant on %s, which reaches everyone with that role',
      (resourceType) => {
        const roleGrant = {
          updated: [{ type: PrincipalType.ROLE, id: SystemRoles.USER, accessRoleId: 'viewer' }],
        };

        it('is refused to a user with PUBLIC_SHARE_ADMIN_ONLY', () => {
          const { res, next } = run(true, resourceType, roleGrant);
          expect(res.status).toHaveBeenCalledWith(403);
          expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({ error: 'PUBLIC_SHARE_ADMIN_ONLY' }),
          );
          expect(next).not.toHaveBeenCalled();
        });

        it('is left to an admin', () => {
          expect(run(true, resourceType, roleGrant, SystemRoles.ADMIN).next).toHaveBeenCalledTimes(
            1,
          );
        });

        it('stays open to a user when offers are off', () => {
          expect(run(false, resourceType, roleGrant).next).toHaveBeenCalledTimes(1);
        });

        it('can still be revoked by a user', () => {
          expect(
            run(true, resourceType, { removed: [{ type: PrincipalType.ROLE, id: 'USER' }] }).next,
          ).toHaveBeenCalledTimes(1);
        });
      },
    );

    it('leaves conversation shared links out: a user still makes them public', () => {
      for (const body of [{ public: true, publicAccessRoleId: 'viewer' }, batchPublic]) {
        expect(run(true, ResourceType.SHARED_LINK, body).next).toHaveBeenCalledTimes(1);
      }
    });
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
