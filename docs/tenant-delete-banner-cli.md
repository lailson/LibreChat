# Tenant selection when deleting a banner

Set `LIBRECHAT_CLI_TENANT_ID` before invoking `npm run delete-banner`; the command requires the target tenant, rejects the system tenant, and selects and deletes only that tenant's banner. Existing automation must supply the variable. The confirmation identifies the selected tenant.
