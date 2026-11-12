# Tenant selection for user bans

Select the tenant explicitly when banning a user:

```sh
npm run ban-user -- user@example.test 10 tenant-a
```

The tenant ID is required and the command rejects the reserved system tenant. The user lookup and ban operation run in the selected tenant context.
