const path = require('node:path');
const fs = require('node:fs/promises');
const yaml = require('js-yaml');
const { loadDefaultInterface } = require('@librechat/data-schemas');
const { configSchema, getConfigDefaults } = require('librechat-data-provider');
const { buildInterfaceRolePolicy, assertBootRolePolicy } = require('@librechat/api/roles');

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
 * The same computation as boot (base roles, or code defaults after G1, plus YAML). While base
 * roles exist, they must carry the policy this version's boot recorded for the same YAML.
 */
async function loadRolePolicy(methods, env = process.env) {
  const raw = await readConfig(env);
  const config = configSchema.parse(yaml.load(raw));
  const interfaceConfig = await loadDefaultInterface({
    config,
    configDefaults: getConfigDefaults(),
  });
  const base = await methods.getInterfaceRolePolicy();
  const policy = await buildInterfaceRolePolicy({ config, interfaceConfig }, base);
  assertBootRolePolicy(policy, await methods.getBootRolePolicy());
  return policy;
}

module.exports = { loadRolePolicy };
