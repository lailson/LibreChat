# Tenant selection for the error gallery

Set `LIBRECHAT_CLI_TENANT_ID` before invoking `npm run create-error-convo`; the command requires the target tenant and rejects the system tenant. The selected user, gallery conversation, and every seeded message belong to that tenant. Existing automation must supply the variable.
