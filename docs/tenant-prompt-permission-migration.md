# Tenant selection for prompt permission migration

Set `LIBRECHAT_CLI_TENANT_ID` before invoking `node config/migrate-prompt-permissions.js`; the command requires the target tenant, rejects the system tenant, and migrates only that tenant's prompt groups. Existing automation must supply the variable.

The legacy `instance` project is considered only when it has the same tenant ID. A project without a tenant and with prompt group references is ambiguous, so the migration stops before writing until an operator reviews and attributes it. This preserves the opportunity to migrate the intended public grants.
