# Tenant interface role policy (task #498, G2)

The boot policy now applies to tenant USER and ADMIN roles without replacing tenant
choices or custom roles. New roles inherit the current base interface policy; inherited
keys follow subsequent YAML changes. Only permission leaves declared by the interface
permission schema are eligible. Capabilities, descriptions and unrelated data are not copied.

#322 (S10-4) and G1 (#330, `backfillTenantId`) are already on `main`. No production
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
  Without a loaded policy or a base role, filling fails closed (`ROLE_POLICY_NOT_LOADED`).

An explicit legacy choice equal to the code default is **not recoverable from the document**.
Review the dry-run, approve only keys you confirmed, and re-save any explicit choice through
the permissions API on this version before migration so it is marked explicitly.

## Base (global) roles

Boot merges the policy into base USER/ADMIN roles **key by key** (`permissions.TYPE.KEY`).
Permission types and keys outside the interface schema are left untouched. An API edit of a
base role is not recorded as an override (overrides are tenant-scoped): it survives boot for
keys that `librechat.yaml` does not configure, and the YAML value wins for configured keys, as
upstream LibreChat does.

**Provenance (`inheritedPermissions`) on base roles covers only the keys the YAML configures**
(the keys boot writes from an explicitly configured `interface` permission type or from the
`memory` settings). It is replaced whole on every boot, so a key the YAML stops configuring
loses its provenance. A base value the YAML does not govern may be an operator's API choice;
it is never recorded as inherited. Consequences once G1 stamps the base roles into a tenant:

- A base API edit of a key the YAML does not configure (for example `RUN_CODE.USE=false`
  without `interface.runCode`) has no provenance, so the first boot after G1 treats it as a
  legacy divergence from the code default and keeps it. Approving it with `--only` is never
  needed to keep it; the next boots keep it too.
- A YAML-configured key keeps following the YAML after G1. If an API edit moved it away from
  the recorded YAML value (after the last pre-G1 boot), the divergence is an explicit choice
  and never comes back.
- Before G1, a base API edit of a YAML-configured key is still replaced by the next boot
  (upstream behaviour, unchanged by this PR): edit it after that boot, or change the YAML.

Tests: `packages/api/src/app/policy.g1.spec.ts` (seed → boot → G1 `backfillTenantId` → boot,
with and without the key in the YAML, and seed → G1 → seed recreating no global role) and
`role.policy.boot.spec.ts` (provenance only for configured keys, global API edit, key merge).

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

`applyInterfaceRolePolicy(policy, configured)` returns a report
`{ tenants, failed: [{ tenantId, role, code }] }`. When it is not empty, boot logs one warning
`[rolePolicy] Boot skipped tenant role policy for some tenants` with the skipped count, the
number of tenants and each skipped `{ tenantId, role, code }` (tenant ids, fixed role names and
stable codes only; no user data or error messages). That log line is the report's consumer;
there is no other accessor. A skipped tenant keeps its previous permissions until the cause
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
or code defaults once G1 moved them, plus the YAML. Before running, it checks that the
YAML-configured keys match what this version's boot recorded, and fails with "boot this
application version with it first" otherwise:

- **Before G1**, every configured key must be recorded with the same value on the base roles.
- **After G1**, the target tenant's keys that still follow boot (with provenance, unchanged
  since and not overridden) must agree with the YAML. Keys boot never applied to that tenant
  (no provenance, a divergence, an override) cannot be checked and are skipped by the check;
  a tenant boot skipped (see the boot warning) may therefore fail until boot succeeds for it.
- With no base role and no tenant (no target), the check refuses to run.

Boot again with the deployed YAML, then rerun. Tenant roles created later inherit the base
roles before G1, or the policy loaded at boot after it (shared by every `createMethods`
instance on the connection); with neither, creation fails with `ROLE_POLICY_NOT_LOADED`
rather than using code defaults. Do not mix old and new application versions while
migrating: old writers cannot record explicit overrides.
