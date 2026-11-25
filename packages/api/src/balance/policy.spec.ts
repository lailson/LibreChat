import type { AppConfig } from '@librechat/data-schemas';
import { createWeeklyPolicyResolver } from './policy';

const weekly = { enabled: true, general: 100, premium: 50 };

function resolverWith(balance: AppConfig['balance'], scope = { role: 'USER', tenantId: 't1' }) {
  const getAppConfig = jest.fn(async () => ({ balance }) as AppConfig);
  const findUserScope = jest.fn(async (_user: string) => scope);
  return { getAppConfig, resolve: createWeeklyPolicyResolver({ getAppConfig, findUserScope }) };
}

describe('createWeeklyPolicyResolver', () => {
  it("resolves the parsed policy in the target user's role and tenant scope", async () => {
    const { getAppConfig, resolve } = resolverWith({ enabled: true, weekly });
    expect(await resolve('u1')).toMatchObject({ ...weekly, maxResetsPerWeek: 1 });
    expect(getAppConfig).toHaveBeenCalledWith({ role: 'USER', userId: 'u1', tenantId: 't1' });
  });

  it.each([
    [{ enabled: false, weekly }],
    [{ enabled: true }],
    [{ enabled: true, weekly: { ...weekly, enabled: false } }],
  ])('returns undefined without an enabled weekly policy: %j', async (balance) => {
    expect(await resolverWith(balance as AppConfig['balance']).resolve('u1')).toBeUndefined();
  });

  it('returns undefined for a missing user without reading the config', async () => {
    const getAppConfig = jest.fn();
    const resolve = createWeeklyPolicyResolver({ getAppConfig, findUserScope: async () => null });
    expect(await resolve('missing')).toBeUndefined();
    expect(getAppConfig).not.toHaveBeenCalled();
  });
});
