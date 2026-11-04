# Tenant selection for agent permission migration

Set `LIBRECHAT_CLI_TENANT_ID` before invoking `node config/migrate-agent-permissions.js`; the command requires the target tenant, rejects the system tenant, and migrates only that tenant's agents. Existing automation must supply the variable.

The legacy `instance` project is considered only when it has the same tenant ID. A project without a tenant cannot be attributed safely and is not used to infer public access; operators must review and attribute legacy project data before running the migration if those public grants must be preserved.
