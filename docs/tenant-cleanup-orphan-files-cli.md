# Tenant selection when cleaning orphan files

Set `LIBRECHAT_CLI_TENANT_ID` and pass `--side=records` when invoking `node config/cleanup-orphan-files.js`. The command checks and deletes only orphan records in that tenant; it remains a dry run unless `--apply` is supplied. Existing automation must supply the tenant and side.

Blob cleanup (`--side=blobs` or the default `both`) is unavailable until references and concurrent writes across tenants can be fenced safely. A tenant-only reference scan cannot establish that a blob is unused by other tenants.
