import type { AppConfig } from '@librechat/data-schemas';
import { buildInitialBalance } from '~/middleware/checkBalance';
import { createWeeklyResetResolvers } from './policy';
import { getBalanceConfig } from '~/app/config';

const weekly = { enabled: true, general: 100, premium: 50 };

function resolversWith(balance: AppConfig['balance'], scope = { role: 'USER', tenantId: 't1' }) {
  const getAppConfig = jest.fn(async () => ({ balance }) as AppConfig);
  const findUserScope = jest.fn(async (_user: string) => scope);
  return { getAppConfig, ...createWeeklyResetResolvers({ getAppConfig, findUserScope }) };
}

describe('resolvePolicy', () => {
  it("resolves the parsed policy in the target user's role and tenant scope", async () => {
    const { getAppConfig, resolvePolicy } = resolversWith({ enabled: true, weekly });
    expect(await resolvePolicy('u1')).toMatchObject({ ...weekly, maxResetsPerWeek: 1 });
    expect(getAppConfig).toHaveBeenCalledWith({ role: 'USER', userId: 'u1', tenantId: 't1' });
  });

  it.each([
    [{ enabled: false, weekly }],
    [{ enabled: true }],
    [{ enabled: true, weekly: { ...weekly, enabled: false } }],
  ])('returns undefined without an enabled weekly policy: %j', async (balance) => {
    expect(
      await resolversWith(balance as AppConfig['balance']).resolvePolicy('u1'),
    ).toBeUndefined();
  });

  it('returns undefined for a missing user without reading the config', async () => {
    const getAppConfig = jest.fn();
    const { resolvePolicy, resolveInitialBalance } = createWeeklyResetResolvers({
      getAppConfig,
      findUserScope: async () => null,
    });
    expect(await resolvePolicy('missing')).toBeUndefined();
    expect(await resolveInitialBalance('missing')).toBeUndefined();
    expect(getAppConfig).not.toHaveBeenCalled();
  });
});

describe('resolveInitialBalance', () => {
  it('equals what the first admission builds from the same config', async () => {
    const balance = {
      enabled: true,
      startBalance: 2500,
      autoRefillEnabled: true,
      refillIntervalValue: 7,
      refillIntervalUnit: 'days' as const,
      refillAmount: 900,
      weekly,
    };
    const { resolveInitialBalance } = resolversWith(balance);
    const admission = buildInitialBalance(
      'u1',
      getBalanceConfig({ balance } as AppConfig) ?? undefined,
    );
    expect(await resolveInitialBalance('u1')).toEqual({
      ...admission,
      lastRefill: expect.any(Date),
    });
    expect(admission).toMatchObject({ tokenCredits: 2500, refillAmount: 900 });
  });

  it('is undefined without startBalance, like admission (which then falls back to zero)', async () => {
    const { resolveInitialBalance } = resolversWith({ enabled: true, weekly });
    expect(await resolveInitialBalance('u1')).toBeUndefined();
  });
});
