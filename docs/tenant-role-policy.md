# Tenant interface role policy (task #498, G2)

The boot policy now applies to tenant USER and ADMIN roles without replacing tenant
choices or custom roles. New roles inherit the current base interface policy; inherited
keys follow subsequent YAML changes. Only permission leaves declared by the interface
permission schema are eligible. Capabilities, descriptions and unrelated data are not copied.

This change is stacked on #322 (S10-4). Deploy both changes together. No production
migration or strict-mode activation is performed by this PR.

## Existing roles and explicit choices

Legacy role documents do not distinguish a default value from an operator who explicitly
selected the same value. The migration uses the rule approved for task #498:

- A legacy value different from the code's `roleDefaults` is preserved.
- A value equal to the code default but different from the policy is **ambiguous**: it may be
  an explicit admin denial. It changes only when that exact key is approved with
  `--apply-inherited --only ROLE.TYPE.KEY`.
- A value already equal to the policy, without provenance, is an **adoption** candidate.
  Approving it records `inheritedPermissions` so later YAML changes propagate. Dry-run lists
  each adoption (`"adoption": true`) and counts them apart from differences.
- API permission edits record the exact submitted keys as explicit overrides, including an
  edit that leaves the boolean unchanged. These keys are always preserved, also by boot.
  Only callers that pass `explicitPermissions` to `updateRoleByName` record overrides
  (`/api/roles/:role/<type>` and `updateAccessPermissions`); name or description edits and
  internal whole-document writes record none.
- Confirmed inheritance records the applied value. Later boot updates follow that value;
  a divergent value is preserved. Custom role names are never considered by this migration.
- Missing leaves of an existing tenant USER/ADMIN role (for example, a permission type added
  by a new release) are filled from the boot policy, with provenance, not from code defaults.

An explicit legacy choice equal to the code default is **not recoverable from the document**.
Review the dry-run, approve only keys you confirmed, and re-save any explicit choice through
the permissions API on this version before migration so it is marked explicitly.

## Base (global) roles

Boot merges the policy into base USER/ADMIN roles **key by key** (`permissions.TYPE.KEY` and
`inheritedPermissions.TYPE.KEY`). Permission types and keys outside the interface schema are
left untouched. An API edit of a base role is not recorded as an override (overrides are
tenant-scoped): it survives boot for keys that `librechat.yaml` does not configure, and the
YAML value wins for configured keys, as upstream LibreChat does. Tests:
`role.policy.boot.spec.ts` (global API edit, key merge).

After G1 moved the base roles, nothing recreates them:

- `getRoleByName` without a tenant context reads only the base partition (`tenantId: null`),
  never another tenant's role, and does not create a base role once the deployment is
  partitioned. In strict mode the context-less query is rejected by the tenant plugin.
- The seed creates base roles only when no tenant-stamped role **or user** exists, so a
  momentarily empty tenant role partition cannot resurrect globals. `__SYSTEM__` records
  never count as tenant partitions.

## Boot behaviour

Each tenant is reconciled independently. A concurrent edit (guarded write matched nothing)
is retried once with a fresh read; if it conflicts again, boot logs the tenant id, role name
and permission key (no user data) as a warning and continues with the other tenants. Any
other per-tenant failure (a corrupted role document, a rejected write, a validation error)
is logged as an error with the tenant id, role name, the stable code
`ROLE_POLICY_TENANT_FAILED` and the error class name only (no message, which could echo
document contents), and boot continues. Only infrastructure failures (lost or unreachable
MongoDB connection) still fail boot, after the remaining tenants finish.

`applyInterfaceRolePolicy` returns, and `getRolePolicyBootReport()` keeps, a report
`{ tenants, failed: [{ tenantId, role, code }] }`; boot logs one warning with the skipped
count when it is not empty. A skipped tenant keeps its previous permissions until the cause
is fixed and the application boots again (or the CLI is run for that tenant). The CLI never
retries: a conflict exits nonzero so the operator reruns it.

## Offline, one tenant at a time

Use the same maintenance window as G1: stop all application writers and restart them after
the migration. With `USE_REDIS` enabled (parsed like the application: `true`, any case) the
CLI evicts the shared Redis role cache; without
Redis the cache is in-process, the CLI prints a warning, and writers must be stopped and
restarted. The CLI closes its database and Redis connections and exits on its own, so its
output is never cut short. Do not run it against a live application. Keep the backup and stop/restart gates
from the strict-mode runbook; this document does not authorize production execution.

Use the deployed local YAML file, database URI and tenant identity. The tenant variable is
mandatory, validates the same restricted identifier syntax as G1, and rejects `__SYSTEM__`.
`CONFIG_PATH` must refer to a local YAML file; the default is `librechat.yaml` at the project
root. **A missing file is fatal** (`librechat.yaml not found`) for this CLI and for
`ensure-tenant-roles`: code defaults would otherwise be recorded as inherited policy.

```sh
LIBRECHAT_CLI_TENANT_ID=tenant-a npm run migrate:role-policy
LIBRECHAT_CLI_TENANT_ID=tenant-a npm run migrate:role-policy -- --execute
LIBRECHAT_CLI_TENANT_ID=tenant-a npm run migrate:role-policy -- --execute \
  --apply-inherited --only USER.RUN_CODE.USE --only ADMIN.BOOKMARKS.USE
LIBRECHAT_CLI_TENANT_ID=tenant-a npm run migrate:role-policy:dry-run
```

The first and last commands never write. `--execute` alone applies only keys with
provenance or missing keys; ambiguous differences and adoptions stay `applied: false`.
`--apply-inherited` without at least one `--only ROLE.TYPE.KEY` (and `--only` without
`--apply-inherited`) is refused before connecting. An `--only` key that the policy does not
govern (a typo such as `USER.RUN_CODES.USE`) exits nonzero, listing those keys, before any
key is reconciled or written. The summary line reports `differences`, `adoptions`,
`applied`, `ambiguous` and `unmatchedApprovals` (valid approved keys with nothing to apply:
already in sync or overridden). Re-running the same command applies nothing and succeeds. Output contains only fixed system
role names, permission keys, booleans and counts; it contains no tenant id, custom role
names, user identifiers or database diagnostics. Failures exit nonzero with a static message.

The CLI computes the policy with the same function as boot: base roles (`tenantId: null`),
or code defaults once G1 moved them, plus the YAML. While base roles exist, the CLI requires
them to carry the policy recorded by this version's boot for that YAML
(`inheritedPermissions`); otherwise it fails with "boot this application version with it
first". Boot again with the deployed YAML, then rerun. After G1 no base role remains, and
boot and CLI both compute code defaults plus YAML. Missing tenant roles created later inherit
the policy loaded at boot. Do not mix old and new application versions while migrating: old
writers cannot record explicit overrides.
