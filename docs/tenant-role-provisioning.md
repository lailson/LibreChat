# Provision tenant roles

After a tenant is provisioned, run `node config/ensure-tenant-roles.js <tenant-id>` against the intended database. The command is idempotent and creates or backfills that tenant's USER and ADMIN roles only; it does not apply the deployment-wide interface configuration to them. Startup initializes and updates only the legacy roles with no tenant.

The deployment or admin provisioning workflow must call this command after creating a tenant. This repository does not include that external workflow; it must be updated separately before relying on automatic provisioning.

## Grant code execution to a custom role

For task #404, use the existing roles API to grant `RUN_CODE.USE` to `Coordenador` in `labschat-ai` (option A). No fork default or inheritance change is needed. The previous implementation branch, `lailson/task-404-run-code-custom-role`, was merged in [PR #314](https://github.com/TheCapybaraLabs/labschat/pull/314); its regression tests already protect this behavior.

`interface.runCode` synchronizes the legacy USER and ADMIN roles at startup. It does not overwrite custom roles, including when set to `false`. The tool gate reads the caller's own role document, so a custom role must receive its own explicit grant; copying USER's permissions or changing the deployment-wide YAML is unnecessary.

### Operational procedure

The owner approved enabling the grant on 22 November 2026; coordination will schedule execution after the Sebrae cutover. The card's 21 November decision requires the AppArmor option 2a profile first; confirm that prerequisite has been fulfilled or explicitly superseded before applying the grant. This documentation does not apply it, deploy anything, or assert that the prerequisite is complete.

Use the administrative roles integration (panel or Ansible calling the API) with an authenticated identity scoped to `labschat-ai`. Tenant scope comes from the authenticated request context, not the role name or the JSON payload. The routes require `ACCESS_ADMIN`, plus `READ_ROLES` for reads and `MANAGE_ROLES` for updates. Do not use a platform/global context or a different tenant's identity.

1. Read `GET /api/admin/roles/Coordenador` and record the existing `role.permissions.RUN_CODE.USE` value. Confirm the target tenant and role before writing. Also record USER, ADMIN and a restricted custom role as controls.
2. Send `PATCH /api/admin/roles/Coordenador/permissions` with only this body:

   ```json
   { "permissions": { "RUN_CODE": { "USE": true } } }
   ```

   The handler merges the permission update into the existing role; do not send a replacement role or copy all USER permissions. URL-encode the role name when adapting the procedure for other names.

3. Require HTTP 200 and `role.permissions.RUN_CODE.USE === true`, then repeat the GET to verify persistence. Verify the control roles retain their previous permissions. Treat 401/403, 404 and 5xx as failures, not successful grants.
4. Refresh the affected user's session/page so cached client role data is reloaded. In a new conversation as a Coordenador user, enable the code interpreter and ask it to execute `print(1 + 1)` in Python. Require an actual successful tool execution with output `2`, not just a model answer. Verify code execution is still unavailable to the restricted control role. A permission grant alone does not provision the code execution service or its credentials.
5. To revoke the grant, repeat the same PATCH with `USE: false`, read it back, refresh the user session and verify denial. If the recorded initial value was already `true`, this operation made no permission change to undo.

The task remains operationally pending until the authorized operator records the tenant-scoped grant and its verification. Keep credentials and authenticated request headers out of logs, documentation and version control.

### API commands for the scheduled operation

Set `LABSCHAT_BASE_URL` to the approved labschat-ai deployment origin and `LABSCHAT_ADMIN_HEADERS` to an existing secret-file path outside this repository, readable only by the operator, containing the authenticated `Authorization` header for that tenant's administrator. Obtain these through the existing operational secret workflow; do not paste a token into a command or enable shell tracing. The URL alone does not establish tenant scope: verify the administrator's tenant before running these commands.

Run in Bash with pipeline failure propagation enabled, and stop on any failed command:

```sh
set -o pipefail
```

Read the existing grant:

```sh
curl --fail --silent --show-error \
  --header @"${LABSCHAT_ADMIN_HEADERS:?Set the tenant admin header file}" \
  "${LABSCHAT_BASE_URL:?Set the approved deployment origin}/api/admin/roles/Coordenador" \
  | jq '{name: .role.name, runCode: .role.permissions.RUN_CODE.USE}'
```

Grant RUN_CODE to Coordenador, matching USER's intended enabled capability without changing USER or any other role:

```sh
curl --fail --silent --show-error --request PATCH \
  --header @"${LABSCHAT_ADMIN_HEADERS:?Set the tenant admin header file}" \
  --header 'Content-Type: application/json' \
  --data '{"permissions":{"RUN_CODE":{"USE":true}}}' \
  "${LABSCHAT_BASE_URL:?Set the approved deployment origin}/api/admin/roles/Coordenador/permissions"
```

Read-back proof (must print `true` and exit successfully), followed by the Coordenador tool execution described above:

```sh
curl --fail --silent --show-error \
  --header @"${LABSCHAT_ADMIN_HEADERS:?Set the tenant admin header file}" \
  "${LABSCHAT_BASE_URL:?Set the approved deployment origin}/api/admin/roles/Coordenador" \
  | jq -e '.role.name == "Coordenador" and .role.permissions.RUN_CODE.USE == true'
```

Rollback to the previously denied grant:

```sh
curl --fail --silent --show-error --request PATCH \
  --header @"${LABSCHAT_ADMIN_HEADERS:?Set the tenant admin header file}" \
  --header 'Content-Type: application/json' \
  --data '{"permissions":{"RUN_CODE":{"USE":false}}}' \
  "${LABSCHAT_BASE_URL:?Set the approved deployment origin}/api/admin/roles/Coordenador/permissions"
```

Repeat the GET proof with `== false`, refresh the affected session and verify the tool is denied. Store only the tenant/role, before/after boolean, operation time and tool-test result as evidence.

### Code and regression references

- `api/server/routes/admin/roles.js`: authenticated, capability-protected GET and PATCH routes.
- `packages/api/src/admin/roles.ts`: `updateRolePermissionsHandler` accepts existing custom roles.
- `packages/data-schemas/src/methods/role.ts`: `updateAccessPermissions` merges grants and updates the scoped role cache.
- `packages/api/src/tools/rolePermissions.spec.ts`: grants RUN_CODE from Coordenador's document while withholding it from USER.
- `packages/api/src/app/permissions.spec.ts`: startup reads and rewrites only USER/ADMIN, preserving the custom grant even with `runCode: false`.

Run the existing focused regressions from `packages/api`:

```sh
npm run test:ci -- --runInBand --coverage=false src/app/permissions.spec.ts src/tools/rolePermissions.spec.ts src/admin/roles.spec.ts
```

This is a documentation-only choice of an existing capability, so there is no new production behavior requiring a RED/GREEN implementation cycle.
