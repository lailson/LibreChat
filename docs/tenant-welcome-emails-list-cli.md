# Tenant selection for list-based welcome emails

Set `LIBRECHAT_CLI_TENANT_ID` before invoking `node config/send-welcome-emails-list.js`. The ID is required and the system tenant is rejected. The command connects to MongoDB even without `--password`, and sends only to recipients who are users in the selected tenant; external addresses and users in other tenants are skipped. Sent-log keys now include the tenant ID.

Old email-only entries cannot be assigned to a tenant safely. When a selected user has such an entry, the command stops before sending; an operator must attribute and migrate those entries to `<tenantId>:<email>`, or intentionally choose `--ignore-sent` to allow resending. The companion database-based welcome command must use the same tenant-aware sent-log format.
