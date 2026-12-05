import type { AppConfig, IConfig } from '~/types';
import { BASE_CONFIG_PRINCIPAL_ID } from '~/admin/capabilities';
import { mergeConfigOverrides } from './resolution';

function override(
  overrides: Record<string, unknown>,
  tombstones?: string[],
  principalId = 'role-id',
): IConfig {
  return {
    _id: 'fake',
    principalType: 'role',
    principalId,
    principalModel: 'Role',
    priority: 10,
    overrides,
    tombstones,
    isActive: true,
    configVersion: 1,
  } as unknown as IConfig;
}

const allowance = {
  enabled: true,
  limit: 10_000_000,
  window: { unit: 'month', day: 1, hour: 0, tz: 'America/Fortaleza' },
  models: [{ endpoint: 'openAI', model: 'gpt-6-luna' }],
  maxOutputTokens: 32000,
  groups: {},
  onExhausted: 'block',
};

const withAllowance = {
  balance: { enabled: true, startBalance: 0, allowance },
  config: { balance: { enabled: true, startBalance: 0, allowance } },
} as unknown as AppConfig;

const withoutAllowance = {
  balance: { enabled: true, startBalance: 0 },
  config: { balance: { enabled: true, startBalance: 0 } },
} as unknown as AppConfig;

const raised = { ...allowance, limit: 999_000_000 };

describe('balance.allowance is never taken from a stored override', () => {
  it.each([
    ['a role override', 'role-id'],
    ['the tenant base document', BASE_CONFIG_PRINCIPAL_ID],
  ])('ignores %s that changes the policy', (_label, principalId) => {
    const merged = mergeConfigOverrides(withAllowance, [
      override({ balance: { allowance: raised, startBalance: 5 } }, undefined, principalId),
    ]);
    expect(merged.balance?.allowance).toEqual(allowance);
    expect(merged.balance?.startBalance).toBe(5);
  });

  it('ignores an override that adds a policy the YAML does not have', () => {
    const merged = mergeConfigOverrides(withoutAllowance, [override({ balance: { allowance } })]);
    expect(merged.balance).not.toHaveProperty('allowance');
  });

  it('ignores an override that disables the policy', () => {
    const merged = mergeConfigOverrides(withAllowance, [
      override({ balance: { allowance: { enabled: false } } }),
    ]);
    expect(merged.balance?.allowance).toEqual(allowance);
  });

  it.each([['balance.allowance'], ['balance.allowance.limit'], ['balance']])(
    'keeps the policy through a tombstone on %s',
    (path) => {
      const merged = mergeConfigOverrides(withAllowance, [override({}, [path])]);
      expect(merged.balance?.allowance).toEqual(allowance);
    },
  );

  it('still applies the rest of a balance override', () => {
    const merged = mergeConfigOverrides(withAllowance, [
      override({ balance: { refillAmount: 42 } }),
    ]);
    expect(merged.balance?.refillAmount).toBe(42);
    expect(merged.balance?.allowance).toEqual(allowance);
  });
});
