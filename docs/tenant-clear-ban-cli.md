# Tenant selection for ban administration

Set `LIBRECHAT_CLI_TENANT_ID` before invoking `node config/clear-ban.js`; the ID is required and the system tenant is rejected. Email-based user actions operate on the selected tenant's user ID. Existing automation must supply this variable.

Global listing and clearing (`--list`, `--all`) and IP clearing (`--ip`) are unavailable until shared ban storage is tenant-isolated. Clearing a user ban no longer clears related IP bans: those can affect users in other tenants. A separate storage and runtime design is required to restore those actions safely.
