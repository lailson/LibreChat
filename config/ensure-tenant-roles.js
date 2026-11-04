/** Provision default roles for one tenant after its database tenant record is created. */
const mongoose = require('mongoose');
const { createModels, createMethods, SYSTEM_TENANT_ID } = require('@librechat/data-schemas');
const tenantId = process.argv[2];

if (!tenantId || tenantId.trim() !== tenantId || tenantId === SYSTEM_TENANT_ID) {
  console.error('Usage: node config/ensure-tenant-roles.js <tenant-id>');
  process.exit(1);
}

const connect = require('./connect');

(async () => {
  try {
    await connect();
    createModels(mongoose);
    await createMethods(mongoose).ensureRolesForTenant(tenantId);
    console.log('Tenant roles are ready.');
    await mongoose.disconnect();
  } catch (error) {
    console.error('Could not ensure tenant roles:', error.message);
    await mongoose.disconnect();
    process.exitCode = 1;
  }
})();
