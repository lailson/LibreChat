# Tenant selection for welcome emails

Set `LIBRECHAT_CLI_TENANT_ID` before invoking `node config/send-welcome-emails.js`. The ID is required, the system tenant is rejected, and user selection occurs in the specified tenant. Sent-log keys now include the tenant ID.

Old email-only entries cannot be assigned to a tenant safely. When a selected user has such an entry, the command stops before sending; an operator must attribute and migrate those entries to `<tenantId>:<email>`, or intentionally choose `--ignore-sent` to allow resending. The companion `send-welcome-emails-list.js` also needs tenant isolation and must not be assumed to understand the new keys until updated.
