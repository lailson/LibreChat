# Tenant selection when deleting files by context

Set `LIBRECHAT_CLI_TENANT_ID` before invoking `node config/delete-files-by-context.js`; the ID is required, the system tenant is rejected, and the confirmation identifies the tenant. Existing automation must supply the variable.

`--delete-physical` is temporarily unavailable: a database record alone does not prove that a storage path is exclusive to that tenant. The command rejects the flag before deleting records. Restore physical deletion only after shared storage ownership and concurrent references can be checked safely.
