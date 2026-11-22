import { roleDefaults } from 'librechat-data-provider';
import { getConfigDefaults } from 'librechat-data-provider';
import { logger, loadDefaultInterface } from '@librechat/data-schemas';
import type { AppConfig } from '@librechat/data-schemas';
import {
  buildInterfaceRolePolicy,
  assertBootRolePolicy,
  configureInterfacePermissions,
} from './policy';

it('derives YAML interface permissions without creating global role records', async () => {
  const config = { version: '1.3.1', interface: { runCode: false } };
  const interfaceConfig = await loadDefaultInterface({
    config,
    configDefaults: getConfigDefaults(),
  });
  const appConfig = { config, interfaceConfig } as AppConfig;
  const base = { USER: roleDefaults.USER.permissions, ADMIN: roleDefaults.ADMIN.permissions };
  const result = await buildInterfaceRolePolicy(appConfig, base);
  expect(result.USER?.RUN_CODE.USE).toBe(false);
  expect(result.ADMIN?.RUN_CODE.USE).toBe(false);
  expect(base.USER.RUN_CODE.USE).toBe(true);
});

describe('boot policy mark', () => {
  const policy = { USER: { RUN_CODE: { USE: false } } };
  it('accepts a partition without base roles or a base role marked with the same policy', () => {
    expect(() => assertBootRolePolicy(policy, null)).not.toThrow();
    expect(() =>
      assertBootRolePolicy(policy, {
        USER: { RUN_CODE: { USE: false }, WEB_SEARCH: { USE: true } },
      }),
    ).not.toThrow();
  });
  it.each([{}, { USER: { RUN_CODE: { USE: true } } }])(
    'rejects a missing or different boot mark: %j',
    (recorded) => {
      expect(() => assertBootRolePolicy(policy, recorded)).toThrow(
        expect.objectContaining({ code: 'ROLE_POLICY_BOOT_MISMATCH' }),
      );
    },
  );
});

it('reports the tenants boot skipped without aborting the configuration', async () => {
  const report = { tenants: 2, failed: [{ tenantId: 'a', code: 'ROLE_POLICY_TENANT_FAILED' }] };
  const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
  const result = await configureInterfacePermissions({
    appConfig: { config: {} } as AppConfig,
    getInterfaceRolePolicy: async () => ({ USER: roleDefaults.USER.permissions }),
    applyInterfaceRolePolicy: async () => report,
  });
  expect(result).toBe(report);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('skipped'), { skipped: 1, tenants: 2 });
});
