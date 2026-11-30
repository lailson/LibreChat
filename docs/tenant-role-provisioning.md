# Provision tenant roles

After a tenant is provisioned, run `node config/ensure-tenant-roles.js <tenant-id>` against the intended database. The command is idempotent and creates or backfills that tenant's USER and ADMIN roles only. Existing tenant permissions are preserved; this command is not a policy migration. Startup updates inherited tenant policy and avoids recreating global roles after G1; see [tenant policy migration](tenant-role-policy.md) for existing roles and explicit-choice protection.

New tenant roles, whether provisioned by this command or created lazily on first lookup, take their interface permissions from:

1. the base USER/ADMIN roles, while they exist (before G1): startup wrote the YAML policy onto them, and later API edits of a base role are included;
2. after G1, the policy loaded by startup in the same process (code defaults plus `librechat.yaml`). Every `createMethods(mongoose)` instance on that connection shares it, so roles created by services outside the main model instance follow the YAML too;
3. nothing else: with no base role and no loaded policy, creation fails with `ROLE_POLICY_NOT_LOADED` instead of falling back to code defaults that ignore the YAML.

This inheritance covers only USER and ADMIN. It does not reach custom roles (for example `Coordenador`): they are neither created nor backfilled for a new tenant, and each tenant grants them its own permissions.

A role read or write without a tenant (the system context used at boot, or no context at all, such as a platform administrator without tenant scope) addresses only the base partition (`tenantId: null`), never a same-named role of some tenant. With `TENANT_ISOLATION_STRICT` enabled, a call with no context at all is rejected instead.

When a new or backfilled tenant role inherits a grant above the code default, startup or provisioning logs `[roles] Tenant role inherited grants above the code default` with the tenant, role and keys. That is expected when `librechat.yaml` or a base-role edit widened the policy on purpose; otherwise, review the base policy.

The deployment or admin provisioning workflow must call this command after creating a tenant. This repository does not include that external workflow; it must be updated separately before relying on automatic provisioning.

The provisioning CLI reads the local YAML from `CONFIG_PATH` (default: `librechat.yaml` at the project root) and computes the policy with the same function as boot. **A missing file is always fatal** (`librechat.yaml not found`), whether `CONFIG_PATH` is set or the default is used: there is no fallback to built-in defaults. Before G1 the YAML-configured keys must match what this version's boot recorded on the base roles; after G1 they must match the target tenant's keys that still follow boot (see [tenant policy migration](tenant-role-policy.md)). The command loads the policy in memory and writes only the requested tenant roles.

## Grant code execution to a custom role

For task #404, use the existing roles API to grant `RUN_CODE.USE` to `Coordenador` in `labschat-ai` (option A). No fork default or inheritance change is needed. The previous implementation branch, `lailson/task-404-run-code-custom-role`, was merged in [PR #314](https://github.com/TheCapybaraLabs/labschat/pull/314); its regression tests already protect this behavior.

`interface.runCode` synchronizes the legacy USER and ADMIN roles at startup. It does not overwrite custom roles, including when set to `false`. The tool gate reads the caller's own role document, so a custom role must receive its own explicit grant; copying USER's permissions or changing the deployment-wide YAML is unnecessary.

### Operational procedure

The owner approved enabling the grant on 22 November 2026; coordination will schedule execution after the Sebrae cutover. The owner's 18 November 2026 decision accepts the unconfined runner risk until 18 December 2026: AppArmor option 2a must be deployed by that deadline or the acceptance renewed in writing. With AppArmor/seccomp unconfined, an NsJail escape gives root on the host and access to session files from all tenants and stack secrets. Confirm that this acceptance remains valid before the scheduled operation. This documentation does not apply it, deploy anything, or assert that the prerequisite is complete.

Use the administrative roles integration (panel or Ansible calling the API) with an authenticated identity scoped to `labschat-ai`. Tenant scope comes from the authenticated request context, not the role name or the JSON payload. The routes require `ACCESS_ADMIN`, plus `READ_ROLES` for reads and `MANAGE_ROLES` for updates. **STOP if the authenticated administrator has no tenant or belongs to another tenant: a platform administrator without tenant scope targets legacy roles, not labschat-ai.** Do not add `X-Tenant-Id`: that header applies only before authentication and when `TRUST_TENANT_HEADER` is enabled; it cannot override the authenticated identity.

1. Confirm `GET /api/user` reports the approved tenant ID for labschat-ai using the same administrator JWT that will perform the PATCH. Read `GET /api/admin/roles/Coordenador` and record whether `role.permissions.RUN_CODE.USE` exists and its value. The expected state is explicit `false` (measured on 10 November); if absent, stop before granting and return the decision to coordination, because default inheritance and explicit denial are not identical. Record USER, ADMIN and a restricted custom role as controls.
2. Send `PATCH /api/admin/roles/Coordenador/permissions` with only this body:

   ```json
   { "permissions": { "RUN_CODE": { "USE": true } } }
   ```

   The handler merges the permission update into the existing role; do not send a replacement role or copy all USER permissions. URL-encode the role name when adapting the procedure for other names.

3. Require HTTP 200 and `role.permissions.RUN_CODE.USE === true`, then repeat the GET to verify persistence. Verify the control roles retain their previous permissions. Treat 401/403, 404 and 5xx as failures, not successful grants.
4. Refresh the affected user's session/page so cached client role data is reloaded. In a new conversation as a Coordenador user, enable the code interpreter and ask it to execute `print(1 + 1)` in Python. Require an actual successful tool execution with output `2`, not just a model answer. Verify code execution is still unavailable to the restricted control role. A permission grant alone does not provision the code execution service or its credentials.
5. Restore the recorded explicit `false` via PATCH, read it back, refresh the user session and verify denial. This procedure stops on any initial value other than explicit `false`, including an already-enabled role, so it never overwrites an unexpected starting state. The API cannot remove a permission key: neither `null` nor a fictional DELETE endpoint restores absence.

The task remains operationally pending until the authorized operator records the tenant-scoped grant and its verification. Keep credentials and authenticated request headers out of logs, documentation and version control.

### API commands for the scheduled operation

Set `LABSCHAT_BASE_URL` to the approved labschat-ai deployment origin and `LABSCHAT_ADMIN_HEADERS` to an existing secret-file path outside this repository, readable only by the operator, containing the authenticated `Authorization` header for that tenant's administrator. Obtain these through the existing operational secret workflow; do not paste a token into a command or enable shell tracing. The URL alone does not establish tenant scope: verify the administrator's tenant before running these commands.

Run in Bash with pipeline failure propagation enabled, and stop on any failed command:

```sh
set -euo pipefail
umask 077
LABSCHAT_EVIDENCE_DIR=$(mktemp -d)
: "${LABSCHAT_TENANT_ID:?Set the approved tenant ID for labschat-ai}"
: "${LABSCHAT_RESTRICTED_ROLE:?Set an existing restricted custom role}"
```

Confirm the administrator's tenant first. Obtain `LABSCHAT_TENANT_ID` independently from the approved tenant inventory (not from this response); it is the tenant's stored ID, which need not equal its display name. Only the tenant and role are retained from the identity response:

```sh
curl --fail --silent --show-error \
  --header @"${LABSCHAT_ADMIN_HEADERS:?Set the tenant admin header file}" \
  "${LABSCHAT_BASE_URL:?Set the approved deployment origin}/api/user" \
  | jq '{tenantId, role}' > "$LABSCHAT_EVIDENCE_DIR/admin.json"
cat "$LABSCHAT_EVIDENCE_DIR/admin.json"
jq -e --arg tenant "$LABSCHAT_TENANT_ID" \
  '.tenantId != null and .tenantId != "" and .tenantId == $tenant' \
  "$LABSCHAT_EVIDENCE_DIR/admin.json"
```

Read and record the original state, preserving the distinction between absent and `false`. A failed check means STOP and report the recorded state to coordination; do not run the grant:

```sh
curl --fail --silent --show-error \
  --header @"$LABSCHAT_ADMIN_HEADERS" \
  "$LABSCHAT_BASE_URL/api/admin/roles/Coordenador" \
  | jq '{name: .role.name,
         present: ((.role.permissions.RUN_CODE // {}) | has("USE")),
         value: .role.permissions.RUN_CODE.USE}' \
  > "$LABSCHAT_EVIDENCE_DIR/original.json"
cat "$LABSCHAT_EVIDENCE_DIR/original.json"
jq -e '.name == "Coordenador" and .present == true and .value == false' \
  "$LABSCHAT_EVIDENCE_DIR/original.json"
```

Read all permissions of the three control roles before the grant. Choose a restricted role distinct from USER, ADMIN and Coordenador. The function is reused for the after snapshot; all names are URL-encoded:

```sh
case "$LABSCHAT_RESTRICTED_ROLE" in
  USER|ADMIN|Coordenador) echo 'Choose a distinct restricted role' >&2; exit 1 ;;
esac
snapshot_controls() {
  for role in USER ADMIN "$LABSCHAT_RESTRICTED_ROLE"; do
    encoded_role=$(jq -rn --arg role "$role" '$role | @uri')
    curl --fail --silent --show-error \
      --header @"$LABSCHAT_ADMIN_HEADERS" \
      "$LABSCHAT_BASE_URL/api/admin/roles/$encoded_role" \
      | jq -e --arg role "$role" \
        'if .role.name == $role then {name: .role.name, permissions: .role.permissions}
         else error("Unexpected control role") end'
  done
}
snapshot_controls | jq -sS 'sort_by(.name)' > "$LABSCHAT_EVIDENCE_DIR/controls-before.json"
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

Verify the control roles are unchanged after the grant (an empty diff is required):

```sh
snapshot_controls | jq -sS 'sort_by(.name)' > "$LABSCHAT_EVIDENCE_DIR/controls-after.json"
diff -u "$LABSCHAT_EVIDENCE_DIR/controls-before.json" "$LABSCHAT_EVIDENCE_DIR/controls-after.json"
```

Rollback to the recorded explicit value. Recheck the initial-state evidence, then derive the payload from it; an absent value is never converted to `false`:

```sh
jq -e '.present == true and .value == false' "$LABSCHAT_EVIDENCE_DIR/original.json"
jq '{permissions: {RUN_CODE: {USE: .value}}}' "$LABSCHAT_EVIDENCE_DIR/original.json" \
  > "$LABSCHAT_EVIDENCE_DIR/rollback.json"
curl --fail --silent --show-error --request PATCH \
  --header @"${LABSCHAT_ADMIN_HEADERS:?Set the tenant admin header file}" \
  --header 'Content-Type: application/json' \
  --data-binary @"$LABSCHAT_EVIDENCE_DIR/rollback.json" \
  "${LABSCHAT_BASE_URL:?Set the approved deployment origin}/api/admin/roles/Coordenador/permissions"
```

Repeat the GET proof with `== false`, refresh the affected session and verify the tool is denied. Retain the private evidence directory with the tenant/role, key presence, original value and control snapshots, plus operation time and tool-test result; it contains no JWT. Do not commit these operational records.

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
