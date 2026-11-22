import { roleDefaults } from 'librechat-data-provider';
import { getConfigDefaults } from 'librechat-data-provider';
import { loadDefaultInterface } from '@librechat/data-schemas';
import type { AppConfig } from '@librechat/data-schemas';
import { buildInterfaceRolePolicy } from './policy';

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
