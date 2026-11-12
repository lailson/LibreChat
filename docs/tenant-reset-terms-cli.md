# Tenant selection when resetting terms acceptance

Set `LIBRECHAT_CLI_TENANT_ID` to the target tenant before invoking `node config/reset-terms.js`. The command shows the tenant in its confirmation, requires a valid ID, and rejects the reserved system tenant. Existing automation must supply the variable.
