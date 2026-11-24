const path = require('node:path');
const fs = require('node:fs/promises');
const yaml = require('js-yaml');
const { loadDefaultInterface } = require('@librechat/data-schemas');
const { configSchema, getConfigDefaults } = require('librechat-data-provider');
const {
  isEnabled,
  assertBootRolePolicy,
  buildInterfaceRolePolicy,
} = require('@librechat/api/roles');

/** Offline tools never fall back to code defaults: a missing file would read as "inherited". */
async function readConfig(env) {
  const configPath = env.CONFIG_PATH || path.resolve(__dirname, '..', 'librechat.yaml');
  try {
    return await fs.readFile(configPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw Object.assign(new Error('librechat.yaml not found'), {
        code: 'ROLE_POLICY_CONFIG_MISSING',
      });
    }
    throw error;
  }
}

/**
 * The same computation as boot (base roles, or the code defaults after G1, plus YAML). The
 * YAML-configured keys must match what this version's boot recorded: on the base roles before
 * G1, or on the tenant's roles after it.
 */
async function loadRolePolicy(methods, tenantId, env = process.env) {
  const raw = await readConfig(env);
  const config = configSchema.parse(yaml.load(raw));
  const interfaceConfig = await loadDefaultInterface({
    config,
    configDefaults: getConfigDefaults(),
  });
  const base = await methods.getInterfaceRolePolicy();
  const { policy, configured } = await buildInterfaceRolePolicy({ config, interfaceConfig }, base);
  assertBootRolePolicy(configured, await methods.getBootRolePolicy(tenantId));
  return policy;
}

/** Same boolean parsing as the application, so the CLI and the app agree on the cache. */
function usesSharedRoleCache(env = process.env) {
  return isEnabled(env.USE_REDIS);
}

/** Open Redis clients keep the event loop alive; close them instead of forcing an exit. */
async function closeSharedRoleCache({ ioredisClient, keyvRedisClient }) {
  await Promise.allSettled([
    ioredisClient?.quit(),
    keyvRedisClient?.isOpen ? keyvRedisClient.disconnect() : undefined,
  ]);
}

module.exports = { loadRolePolicy, usesSharedRoleCache, closeSharedRoleCache };
