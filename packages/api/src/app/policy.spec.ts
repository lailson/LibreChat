import { roleDefaults } from 'librechat-data-provider';
import { getConfigDefaults } from 'librechat-data-provider';
import { logger, loadDefaultInterface } from '@librechat/data-schemas';
import type { AppConfig } from '@librechat/data-schemas';
import {
  buildInterfaceRolePolicy,
  assertBootRolePolicy,
  configureInterfacePermissions,
} from './policy';

const base = () => ({
  USER: structuredClone(roleDefaults.USER.permissions),
  ADMIN: structuredClone(roleDefaults.ADMIN.permissions),
});

const appConfigFor = async (config: AppConfig['config']) =>
  ({
    config,
    interfaceConfig: await loadDefaultInterface({ config, configDefaults: getConfigDefaults() }),
  }) as AppConfig;

it('derives YAML interface permissions without creating global role records', async () => {
  const roles = base();
  const { policy } = await buildInterfaceRolePolicy(
    await appConfigFor({ version: '1.3.1', interface: { runCode: false } }),
    roles,
  );
  expect(policy.USER?.RUN_CODE.USE).toBe(false);
  expect(policy.ADMIN?.RUN_CODE.USE).toBe(false);
  expect(roles.USER.RUN_CODE.USE).toBe(true);
});

it('reports as configured only the keys the YAML governs, never base role values', async () => {
  const roles = base();
  roles.USER.BOOKMARKS.USE = false;
  const { policy, configured } = await buildInterfaceRolePolicy(
    await appConfigFor({ version: '1.3.1', interface: { runCode: false } }),
    roles,
  );
  expect(policy.USER?.BOOKMARKS.USE).toBe(false);
  expect(configured.USER).toEqual({ RUN_CODE: { USE: false } });
  expect(configured.ADMIN).toEqual({ RUN_CODE: { USE: false } });

  const empty = await buildInterfaceRolePolicy(await appConfigFor({ version: '1.3.1' }), base());
  expect(empty.configured).toEqual({});
});

describe('boot policy mark', () => {
  const configured = { USER: { RUN_CODE: { USE: false } } };
  it('accepts base roles marked with the same configured keys', () => {
    expect(() =>
      assertBootRolePolicy(configured, {
        source: 'base',
        policy: { USER: { RUN_CODE: { USE: false }, WEB_SEARCH: { USE: true } } },
      }),
    ).not.toThrow();
  });
  it.each([{}, { USER: { RUN_CODE: { USE: true } } }])(
    'rejects base roles with a missing or different mark: %j',
    (policy) => {
      expect(() => assertBootRolePolicy(configured, { source: 'base', policy })).toThrow(
        expect.objectContaining({ code: 'ROLE_POLICY_BOOT_MISMATCH' }),
      );
    },
  );
  it('after G1 checks the tenant keys that still follow boot, and only those', () => {
    expect(() => assertBootRolePolicy(configured, { source: 'tenant', policy: {} })).not.toThrow();
    expect(() =>
      assertBootRolePolicy(configured, {
        source: 'tenant',
        policy: { USER: { RUN_CODE: { USE: true } } },
      }),
    ).toThrow(expect.objectContaining({ code: 'ROLE_POLICY_BOOT_MISMATCH' }));
  });
  it('refuses to run without anything recorded by boot', () => {
    expect(() => assertBootRolePolicy(configured, null)).toThrow(
      expect.objectContaining({ code: 'ROLE_POLICY_BOOT_MISMATCH' }),
    );
  });
});

it('logs the skipped tenants with their ids and codes', async () => {
  const report = {
    tenants: 3,
    failed: [
      { tenantId: 'a', role: 'USER' as never, code: 'ROLE_POLICY_TENANT_FAILED' },
      { tenantId: 'b', code: 'ROLE_POLICY_CONFLICT' },
    ],
  };
  const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
  const apply = jest.fn(async () => report);
  const result = await configureInterfacePermissions({
    appConfig: await appConfigFor({ version: '1.3.1', interface: { runCode: false } }),
    getInterfaceRolePolicy: async () => base(),
    applyInterfaceRolePolicy: apply,
  });
  expect(result).toBe(report);
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ USER: expect.any(Object) }), {
    USER: { RUN_CODE: { USE: false } },
    ADMIN: { RUN_CODE: { USE: false } },
  });
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('skipped'), {
    skipped: 2,
    tenants: 3,
    failed: [
      { tenantId: 'a', role: 'USER', code: 'ROLE_POLICY_TENANT_FAILED' },
      { tenantId: 'b', code: 'ROLE_POLICY_CONFLICT' },
    ],
  });
});
