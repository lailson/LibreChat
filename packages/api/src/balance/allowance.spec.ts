import { createTxMethods } from '@librechat/data-schemas';
import type { AppConfig } from '@librechat/data-schemas';
import { findMatchingPattern, matchModelName } from '~/utils/tokens';
import { createAppConfigService } from '~/app/service';
import { getPublicBalanceConfig } from '~/app/config';
import { assertAllowancePricing } from './allowance';

const { getValueKey } = createTxMethods(
  {} as never,
  { matchModelName, findMatchingPattern } as never,
);

const allowance = {
  enabled: true,
  limit: 10_000_000,
  window: { unit: 'month' as const, day: 1, hour: 0, tz: 'America/Fortaleza' },
  models: [
    { endpoint: 'openAI', model: 'gpt-6-luna' },
    { endpoint: 'Deepseek', model: 'deepseek-flash' },
    { endpoint: 'requesty-extras', model: 'azure/zz-allowance-only@region' },
  ],
  maxOutputTokens: 32000,
  groups: {},
  onExhausted: 'block' as const,
};

const requesty = {
  name: 'requesty-extras',
  apiKey: 'unused',
  baseURL: 'https://example.invalid',
  models: { default: ['azure/zz-allowance-only@region'] },
  tokenConfig: { 'azure/zz-allowance-only@region': { prompt: 0.1, completion: 0.6, context: 1 } },
};

function appConfig(policy: object | undefined, custom: object[] = [requesty]): AppConfig {
  return {
    balance: { enabled: true, ...(policy ? { allowance: policy } : {}) },
    endpoints: { custom },
  } as unknown as AppConfig;
}

describe('assertAllowancePricing', () => {
  it('accepts models priced by the rate tables or by the endpoint tokenConfig', () => {
    expect(() => assertAllowancePricing(appConfig(allowance), getValueKey)).not.toThrow();
  });

  it('a listed model without an explicit price aborts with a clear error', () => {
    const policy = {
      ...allowance,
      models: [...allowance.models, { endpoint: 'requesty-extras', model: 'zz-unpriced-model' }],
    };
    expect(() => assertAllowancePricing(appConfig(policy), getValueKey)).toThrow(
      /balance\.allowance.*requesty-extras.*zz-unpriced-model/,
    );
  });

  it('a tokenConfig on another endpoint does not price the pair', () => {
    expect(() => assertAllowancePricing(appConfig(allowance, []), getValueKey)).toThrow(
      /azure\/zz-allowance-only@region/,
    );
  });

  it('a tokenConfig entry without both rates is not a price', () => {
    const partial = {
      ...requesty,
      tokenConfig: { 'azure/zz-allowance-only@region': { context: 1 } },
    };
    expect(() => assertAllowancePricing(appConfig(allowance, [partial]), getValueKey)).toThrow(
      /azure\/zz-allowance-only@region/,
    );
  });

  it('does nothing when the allowance is absent or off', () => {
    const unpriced = {
      ...allowance,
      enabled: false,
      models: [{ endpoint: 'x', model: 'zz-unpriced-model' }],
    };
    expect(() => assertAllowancePricing(appConfig(undefined), getValueKey)).not.toThrow();
    expect(() => assertAllowancePricing(appConfig(unpriced), getValueKey)).not.toThrow();
  });
});

describe('the allowance policy stays server-side', () => {
  it('is not part of the public balance config', () => {
    const config = appConfig(allowance);
    expect(getPublicBalanceConfig(config)).not.toHaveProperty('allowance');
    expect(config.balance?.allowance).toBe(allowance);
  });
});

describe('getAppConfig with a stored override', () => {
  function createCache() {
    const store = new Map<string, unknown>();
    return {
      get: jest.fn((key: string) => Promise.resolve(store.get(key))),
      set: jest.fn((key: string, value: unknown) => {
        store.set(key, value);
        return Promise.resolve(undefined);
      }),
      delete: jest.fn((key: string) => Promise.resolve(store.delete(key))),
    };
  }

  it('keeps the YAML policy on fresh and cached per-principal configs', async () => {
    const base = {
      ...appConfig(allowance),
      config: { balance: { enabled: true, allowance } },
    };
    const getApplicableConfigs = jest.fn().mockResolvedValue([
      {
        principalType: 'role',
        principalId: 'USER',
        priority: 10,
        isActive: true,
        overrides: { balance: { allowance: { ...allowance, limit: 1e12 } } },
        tombstones: ['balance.allowance'],
      },
    ]);
    const { getAppConfig } = createAppConfigService({
      loadBaseConfig: jest.fn().mockResolvedValue(base),
      setCachedTools: jest.fn().mockResolvedValue(undefined),
      getCache: jest.fn().mockReturnValue(createCache()),
      cacheKeys: { APP_CONFIG: 'app_config' },
      getApplicableConfigs,
      getUserPrincipals: jest
        .fn()
        .mockResolvedValue([{ principalType: 'role', principalId: 'USER' }]),
    });

    const fresh = await getAppConfig({ role: 'USER', userId: 'uid1', tenantId: 'tenant-a' });
    const cached = await getAppConfig({ role: 'USER', userId: 'uid1', tenantId: 'tenant-a' });

    expect(getApplicableConfigs).toHaveBeenCalledTimes(1);
    expect(fresh.balance?.allowance).toEqual(allowance);
    expect(cached.balance?.allowance).toEqual(allowance);
  });
});
