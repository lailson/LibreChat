import { PrincipalType, ResourceType } from 'librechat-data-provider';
import type { ShareGrantPrincipalDeps } from './shareOffers';
import { appendShareGrantPrincipals } from './shareOffers';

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
