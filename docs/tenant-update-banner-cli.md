# Tenant selection when updating a banner

Set `LIBRECHAT_CLI_TENANT_ID` before invoking `npm run update-banner`; the command requires the target tenant, rejects the system tenant, and creates or updates only that tenant's banner. Existing automation must supply the variable.
