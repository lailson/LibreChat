/** Provision default roles for one tenant after its database tenant record is created. */
require('dotenv').config({ quiet: true });
const mongoose = require('mongoose');
const { createModels, createMethods, SYSTEM_TENANT_ID } = require('@librechat/data-schemas');
const { loadRolePolicy } = require('./role-policy');
const tenantId = process.argv[2];

if (!tenantId || tenantId.trim() !== tenantId || tenantId === SYSTEM_TENANT_ID) {
  console.error('Usage: node config/ensure-tenant-roles.js <tenant-id>');
  process.exit(1);
}

(async () => {
  try {
    if (!process.env.MONGO_URI) {
      throw new Error('MONGO_URI is required');
    }
    await mongoose.connect(process.env.MONGO_URI, { autoIndex: false, autoCreate: false });
    createModels(mongoose);
    const methods = createMethods(mongoose);
    methods.setInitialRolePolicy(await loadRolePolicy(methods, tenantId));
    await methods.ensureRolesForTenant(tenantId);
    console.log('Tenant roles are ready.');
    await mongoose.disconnect();
  } catch {
    console.error(
      'Could not ensure tenant roles; verify tenant, configuration and database availability.',
    );
    await mongoose.disconnect();
    process.exitCode = 1;
  }
})();
