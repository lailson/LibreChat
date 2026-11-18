# Tenant selection when creating a user

Set `LIBRECHAT_CLI_TENANT_ID` to the target tenant before invoking `npm run create-user`; the value is required and the reserved system tenant is rejected. Existing automation must supply this variable. The password continues to be read from standard input, so keep password input out of the process arguments and logs.
