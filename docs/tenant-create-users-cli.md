# Tenant selection when creating users in bulk

Set `LIBRECHAT_CLI_TENANT_ID` to the target tenant before invoking `node config/create-users.js`; the value is required for both dry runs and writes, and the reserved system tenant is rejected. Existing automation must supply this variable.
