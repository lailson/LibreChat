const mockAppConfig = { balance: { allowance: { enabled: true } } };
const mockGetValueKey = jest.fn();
const mockAssertAllowancePricing = jest.fn();
let mockLoadBaseConfig;

jest.mock('~/cache/getLogStores', () => jest.fn(() => ({})));
jest.mock('~/server/services/start/tools', () => ({ loadAndFormatTools: jest.fn(() => ({})) }));
jest.mock('../loadCustomConfig', () => jest.fn().mockResolvedValue({}));
jest.mock('@librechat/data-schemas', () => ({
  AppService: jest.fn(async () => mockAppConfig),
  logger: { error: jest.fn() },
}));
jest.mock('~/models', () => ({
  getApplicableConfigs: jest.fn(),
  getUserPrincipals: jest.fn(),
  getValueKey: mockGetValueKey,
}));
jest.mock('../getCachedTools', () => ({
  setCachedTools: jest.fn(),
  invalidateCachedTools: jest.fn(),
}));
jest.mock('@librechat/api', () => ({
  createAppConfigService: jest.fn((deps) => {
    mockLoadBaseConfig = deps.loadBaseConfig;
    return {
      getAppConfig: jest.fn(),
      clearAppConfigCache: jest.fn(),
      clearOverrideCache: jest.fn(),
    };
  }),
  assertAllowancePricing: mockAssertAllowancePricing,
  clearMcpConfigCache: jest.fn(),
  createCodeEnvironmentRegistry: jest.fn(() => ({})),
  mergeAccessibleCodeEnvironments: jest.fn(({ appConfig }) => appConfig),
}));

require('../app');

describe('base config load checks allowance pricing', () => {
  beforeEach(() => jest.clearAllMocks());

  it('checks the loaded config against the billing price keys', async () => {
    await expect(mockLoadBaseConfig('startup')).resolves.toBe(mockAppConfig);
    expect(mockAssertAllowancePricing).toHaveBeenCalledWith(mockAppConfig, mockGetValueKey);
  });

  it('an unpriced allowance model fails the load', async () => {
    mockAssertAllowancePricing.mockImplementationOnce(() => {
      throw new Error('balance.allowance lists models without an explicit price');
    });
    await expect(mockLoadBaseConfig('startup')).rejects.toThrow(/without an explicit price/);
  });
});
