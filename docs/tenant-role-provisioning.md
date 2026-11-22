# Provision tenant roles

After a tenant is provisioned, run `node config/ensure-tenant-roles.js <tenant-id>` against the intended database. The command is idempotent and creates or backfills that tenant's USER and ADMIN roles only; new roles inherit the corresponding base role permissions after startup applies the deployment-wide interface configuration. Lazy role creation uses the same policy. Existing tenant permissions are preserved; this command is not a policy migration. Startup initializes and updates only the legacy roles with no tenant.

The deployment or admin provisioning workflow must call this command after creating a tenant. This repository does not include that external workflow; it must be updated separately before relying on automatic provisioning.

Run the normal server initialization against the intended database before provisioning tenant roles, so its base roles contain the configured policy. If no base role exists yet, provisioning falls back to the built-in defaults.
