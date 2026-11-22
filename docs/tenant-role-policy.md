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
- A value equal to the code default may inherit the base policy, but changing it requires
  the explicit `--apply-inherited` confirmation. Dry-run lists these differences with
  `ambiguous: true`.
- API permission edits now record the exact submitted keys as explicit overrides,
  including an edit that leaves the boolean unchanged. These keys are always preserved.
- Confirmed inheritance records the applied value. Later boot updates follow that value;
  a divergent value is preserved. Custom role names are never considered by this migration.

An explicit legacy choice equal to the code default is **not recoverable from the document**.
Review the dry-run before confirming inheritance. Re-save any such choice through the
permissions API on this version before migration so it is marked explicitly.

## Offline, one tenant at a time

Use the same maintenance window as G1: stop all application writers and restart them after
the migration. The standalone CLI does not invalidate another process's in-memory role
cache. Do not run it against a live application. Keep the backup and stop/restart gates
from the strict-mode runbook; this document does not authorize production execution.

Use the deployed local YAML file, database URI and tenant identity. The tenant variable is
mandatory, validates the same restricted identifier syntax as G1, and rejects `__SYSTEM__`.
`CONFIG_PATH` must refer to a local YAML file; the default is `librechat.yaml` at the project root.
An absent default file uses the base policy alone; an explicitly configured missing file fails.

```sh
LIBRECHAT_CLI_TENANT_ID=tenant-a npm run migrate:role-policy
LIBRECHAT_CLI_TENANT_ID=tenant-a npm run migrate:role-policy -- --execute
LIBRECHAT_CLI_TENANT_ID=tenant-a npm run migrate:role-policy -- --execute --apply-inherited
LIBRECHAT_CLI_TENANT_ID=tenant-a npm run migrate:role-policy:dry-run
```

The first and last commands never write. `--execute` without `--apply-inherited` skips
ambiguous differences and reports them as `applied: false`. The confirmed command also
adopts eligible unchanged defaults, so later YAML changes can propagate without repeated
confirmation. A subsequent dry-run reports zero differences. Output contains only fixed
system role names, permission keys, booleans and counts; it contains no tenant id, custom
role names, user identifiers or database diagnostics. Failures exit nonzero with a static
message. Unknown or contradictory flags fail before connecting.

The policy is calculated from base roles (`tenantId: null`) plus the current YAML using
the same permission precedence as boot. After G1 moves those base records, code defaults
plus YAML supply the base policy. Boot does not recreate global roles when tenant roles
already exist and no base roles remain. Missing tenant roles created later inherit the
policy loaded at boot. Do not mix old and new application versions while migrating: old
writers cannot record explicit overrides.
