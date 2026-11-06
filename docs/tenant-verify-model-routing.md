# Tenant selection for model routing verification

Set `LIBRECHAT_CLI_TENANT_ID` before invoking `node config/verify-model-routing.js`; the command requires a valid target tenant and scopes message and transaction queries to it. Existing automation must supply the variable.

The `--config` file is still supplied by the operator and is not automatically checked against the selected tenant. Use the correct tenant's configuration for a meaningful verdict.
