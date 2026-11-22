# Provision tenant roles

After a tenant is provisioned, run `node config/ensure-tenant-roles.js <tenant-id>` against the intended database. The command is idempotent and creates or backfills that tenant's USER and ADMIN roles only; new roles inherit the corresponding base role permissions after startup applies the deployment-wide interface configuration. Lazy role creation uses the same policy. Existing tenant permissions are preserved; this command is not a policy migration. Startup updates inherited tenant policy and avoids recreating global roles after G1; see [tenant policy migration](tenant-role-policy.md) for existing roles and explicit-choice protection.

The deployment or admin provisioning workflow must call this command after creating a tenant. This repository does not include that external workflow; it must be updated separately before relying on automatic provisioning.

The provisioning CLI reads the local YAML using CONFIG_PATH (or librechat.yaml) and the same policy calculation as boot. If the default YAML file and base roles are both absent, it falls back to built-in defaults; an explicitly configured missing file is an error. It initializes policy in memory and writes only the requested tenant roles.
