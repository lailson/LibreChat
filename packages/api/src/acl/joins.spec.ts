import { SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import type { JoinedAclEntry } from './joins';
import { scopeAclJoins } from './joins';

interface Principal {
  _id: string;
  name: string;
  tenantId?: string;
}

const joined: JoinedAclEntry<Principal, Principal> = {
  principalType: 'user',
  principalId: 'principal',
  permBits: 1,
  accessRoleId: 'agent_viewer',
  roleTenantId: 'tenant-a',
  userInfo: { _id: 'user', tenantId: 'tenant-a', name: 'A user' },
  groupInfo: { _id: 'group', tenantId: 'tenant-a', name: 'A group' },
};

describe('scopeAclJoins', () => {
  it('keeps documents joined from the current tenant', () => {
    expect(scopeAclJoins(joined, 'tenant-a')).toEqual({
      principalType: 'user',
      principalId: 'principal',
      permBits: 1,
      accessRoleId: 'agent_viewer',
      userInfo: joined.userInfo,
      groupInfo: joined.groupInfo,
    });
  });

  it('keeps an unstamped system access role in any tenant', () => {
    const result = scopeAclJoins({ ...joined, roleTenantId: undefined }, 'tenant-a');
    expect(result.accessRoleId).toBe('agent_viewer');
  });

  it('drops a user, group and access role joined from another tenant', () => {
    const result = scopeAclJoins(
      {
        ...joined,
        roleTenantId: 'tenant-b',
        userInfo: { ...joined.userInfo, tenantId: 'tenant-b' },
        groupInfo: { ...joined.groupInfo, tenantId: 'tenant-b' },
      },
      'tenant-a',
    );
    expect(result).toEqual({
      principalType: 'user',
      principalId: 'principal',
      permBits: 1,
      accessRoleId: undefined,
      userInfo: undefined,
      groupInfo: undefined,
    });
  });

  it('drops an unstamped user or group: only access roles have a shared catalog', () => {
    const legacy: JoinedAclEntry<Principal, Principal> = {
      ...joined,
      userInfo: { _id: 'user', name: 'legacy' },
      groupInfo: { _id: 'group', name: 'legacy' },
    };
    const result = scopeAclJoins(legacy, 'tenant-a');
    expect(result.userInfo).toBeUndefined();
    expect(result.groupInfo).toBeUndefined();
  });

  it.each([undefined, SYSTEM_TENANT_ID])(
    'keeps everything without a tenant scope (%s)',
    (tenant) => {
      const foreign = {
        ...joined,
        roleTenantId: 'tenant-b',
        userInfo: { ...joined.userInfo, tenantId: 'tenant-b' },
      };
      const result = scopeAclJoins(foreign, tenant);
      expect(result.accessRoleId).toBe('agent_viewer');
      expect(result.userInfo).toBe(foreign.userInfo);
    },
  );
});
