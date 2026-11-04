# Provision tenant roles

After a tenant is provisioned, run `node config/ensure-tenant-roles.js <tenant-id>` against the intended database. The command is idempotent and creates or backfills that tenant's USER and ADMIN roles only; it does not apply the deployment-wide interface configuration to them. Startup initializes and updates only the legacy roles with no tenant.

The deployment or admin provisioning workflow must call this command after creating a tenant. This repository does not include that external workflow; it must be updated separately before relying on automatic provisioning.
