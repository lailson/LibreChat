const path = require('node:path');
const fs = require('node:fs/promises');
const yaml = require('js-yaml');
const { loadDefaultInterface } = require('@librechat/data-schemas');
const { configSchema, getConfigDefaults } = require('librechat-data-provider');
const { buildInterfaceRolePolicy } = require('@librechat/api/roles');

/** Local-only configuration, also usable after G1 moves the base role records. */
async function loadRolePolicy(methods, env = process.env) {
  const configPath = env.CONFIG_PATH || path.resolve(__dirname, '..', 'librechat.yaml');
  let raw;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT' || env.CONFIG_PATH) {
      throw error;
    }
  }
  const base = await methods.getInterfaceRolePolicy();
  if (raw === undefined) {
    return base;
  }
  const config = configSchema.parse(yaml.load(raw));
  const interfaceConfig = await loadDefaultInterface({
    config,
    configDefaults: getConfigDefaults(),
  });
  return buildInterfaceRolePolicy({ config, interfaceConfig }, base);
}

module.exports = { loadRolePolicy };
