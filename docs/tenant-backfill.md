# Backfill legacy tenant IDs

This offline administrative CLI prepares an existing **single-tenant stack** for strict tenant
isolation (task #357, G1/G3; audit #358). It does not infer ownership in a shared database.
If any of the 44 writable or four read-only collections contains another tenant, the entire
preflight fails before Mongo writes. Installed unique tenant indexes are also checked against
the projected post-stamp documents before the first update.
Do not use this command to combine stacks or repair mixed-tenant data.

## Usage

Use the release image containing this CLI, or build `data-provider`, `data-schemas`, and `api`
from the repository root. Supply the stack's existing Mongo connection and Redis/cache environment
through the usual secret injection; do not paste connection strings into shell history.
`MONGO_URI` is required by the real CLI. No application models, indexes or collections are created
automatically. `LIBRECHAT_CLI_TENANT_ID` must be the stack's permanent tenant ID, typically its slug.
An absent, blank, invalid or `__SYSTEM__` tenant fails in the CLI itself, before importing the
application runtime or connecting to Mongo. Validation is syntactic: verify the ID against the
deployment inventory, especially for an entirely legacy database with no existing tenant rows.

Execute additionally requires `USE_REDIS=true`, a nonempty `REDIS_URI`, and a nonempty
`REDIS_KEY_PREFIX` or `REDIS_KEY_PREFIX_VAR` resolving to the application's namespace (not both).
`AUTH_USER_DOC` must not be in `FORCED_IN_MEMORY_CACHE_NAMESPACES`. The CLI checks the effective
runtime configuration and Redis client, probes set/get/delete in that namespace, and refuses
to proceed without that probe. Dry-run does not require or probe Redis.

```sh
LIBRECHAT_CLI_TENANT_ID=stack-slug npm run migrate:tenant-backfill
LIBRECHAT_CLI_TENANT_ID=stack-slug npm run migrate:tenant-backfill:dry-run
LIBRECHAT_CLI_TENANT_ID=stack-slug npm run migrate:tenant-backfill -- --execute --batch-size=500 --id-limit=20
```

The first two commands are identical dry runs. Only `--execute` enables writes. Unknown flags,
conflicting `--execute --dry-run`, and invalid batch sizes fail. Batch size defaults to 500 and
is an operational CLI option, independent of `librechat.yaml` and normal request behavior.
`--id-limit` defaults to 20 (range 1–1000) and bounds each diagnostic sample, never the number of
documents checked or updated. Unique-index preflight counts collisions in aggregation and reads
bounded identifier samples separately; it does not accumulate all conflicting IDs in memory.
Unsupported index shapes or server aggregation limits fail in the `indexes` phase before updates.

1. **Deploy the G2 tenant-aware provisioning fix before the first stack.** Stamping base `roles`
   and `configs` does not replace G2: `seedDatabase` can recreate global defaults on restart.
   Verify that deployment-tenant roles/configuration retain the intended interface permissions.
   Rehearse on a disposable restoration and verify the collection counts and indexes.
2. Before applying to a stack, take a fresh backup and stop **all** its application replicas,
   jobs and other writers. Keep Mongo and the stack's Redis available. Use a one-shot admin
   container with the same secrets and network, rather than executing inside a stopped app.
3. Confirm the Redis URI and namespace against the stopped application's environment, not just
   that Redis responds. Run dry-run, inspect counts, then run with `--execute`. Any tenant or
   unique-key conflict requires investigation;
   there is no override flag. Never delete or relabel conflicting records to make the check pass.
4. Require zero remaining legacy documents in writable collections and zero conflicts/duplicate
   entries. Run dry-run again while writers remain stopped. Read-only collections may retain
   intentional legacy/global rows.
5. Run the separate tenant-index migration, then restart the applications with the intended
   strict-mode configuration and smoke-test existing conversations, files, agents, ACLs, prompts,
   marketplace categories, roles and balances.

This command neither deploys nor enables strict mode. A dry run may run with readers active, but
its counts are only a point-in-time observation. Applying while writers are active is unsupported:
the cross-collection preflight is not a transaction or a lock. The update predicate rechecks that
each selected document still has no tenant, and final verification detects remaining legacy rows
or new conflicts. An interrupted execution may have completed earlier batches; rerun safely after
resolving the cause. There is no automatic rollback or cross-collection atomicity guarantee.

User updates invoke the real application's auth document cache invalidator after each batch,
including partially failed batches. The CLI enables store error propagation, checks deletion of
the reverse index and all known cached variants, and repeats the cache probe. A swallowed failure
in the shared best-effort invalidator therefore cannot silently become CLI success.
Keep apps stopped for **at least five seconds after the last write** and until all failures are
resolved. This covers already-expired/missing reverse-index entries and old in-flight snapshots;
never restart a previous process with cached user documents or switch namespaces for migration.
The automated integration uses MongoMemoryServer, a real Keyv store and the real auth invalidator;
this workspace has no `redis-server` binary, so it does not certify TCP Redis or deployment wiring.
The URI/namespace verification and five-second wait are mandatory in the stack rehearsal/runbook.

Idempotence applies to a stopped database. After boot, intentionally recreated global defaults
can collide with already-stamped tenant defaults on another run; the duplicate preflight will
stop rather than guess which role/config to merge. Resolve the G2 provisioning behavior in the
rehearsal, not by deleting defaults to bypass this guard.

## Report and exit status

Each watched collection reports `before / updated / after / conflicts / duplicate_entries`; absent collections
report zeros. Only BSON `null` and an absent field count as missing. Empty strings, arrays and
other malformed values are conflicts, not candidates for repair.

```text
mode=dry-run id_sample_limit=20 before / updated / after / conflicts / duplicate_entries
users: 12 / 0 / 12 / 0 / 0
```

`conflicts` is the complete count of foreign/malformed tenant documents, even if only the first
N identifiers are printed. `duplicate_entries` counts document memberships in colliding unique
keys: a document involved in two index collisions contributes twice. Identifier samples are
deduplicated and capped separately for tenant conflicts and duplicate entries in each collection.
The preflight respects installed index collations, partial filters after stamping, sparse keys
and repeated multikey entries. Compound multikey paths are expanded conservatively; ambiguous
array combinations may refuse a migration rather than allow a missed collision. It checks
installed constraints, not hypothetical future indexes; still rehearse `migrate:tenant-indexes`.

Exit 0 means a successful dry-run without conflicts/duplicates, or a completed execution with no
missing tenants in writable collections or conflicts. Exit 1 means invalid input, a conflict, an operational failure or an
incomplete execution. A dry run intentionally leaves `after` equal to `before`.

Conflict output never prints document bodies, tenant values, names, emails or messages.
ObjectId primary keys are listed directly. Strings, numbers, UUIDs and Binary IDs are represented
as `hmac-sha256:<hex>`, using BSON serialization and a fresh secret salt for each execution; the
salt is never printed or persisted. These samples permit correlation within one report only and
cannot be recomputed or compared across runs. Treat identifiers as restricted operational metadata.
Database/cache failures identify only the collection and phase (`preflight`, `indexes`, `write`,
`invalidate`, `verify` or `cache`), for example `collection=users phase=write`. No raw driver
exception, key value or payload is printed. The CLI silences the imported application logger
so cache subsystem diagnostics cannot disclose raw errors in the report.

## Collection inventory

The manifest lives in `packages/data-schemas/src/migrations/tenantBackfill.ts`. Its integration
test compares it with every model using `applyTenantIsolation` and explicitly classifies all
models with a `tenantId` field, so adding a model requires reviewing the inventory.

| Included collections                                                                                                                                         | Purpose                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `users`, `sessions`, `tokens`, `keys`, `pluginauths`, `refreshtokenbridges`                                                                                  | Identity, credentials and tenant-filtered refresh recovery |
| `conversations`, `messages`, `conversationtags`, `chatprojects`, `sharedlinks`                                                                               | Conversations, projects and public links                   |
| `files`, `codeenvironments`                                                                                                                                  | Stored files and code sessions                             |
| `agents`, `agentapikeys`, `agentcategories`, `actions`, `assistants`, `toolcalls`, `toolfavorites`                                                           | Agents and tools                                           |
| `prompts`, `promptgroups`, `presets`, `memoryentries`, `skills`, `skillfiles`                                                                                | Reusable content                                           |
| `aclentries`, `shareoffers`, `sharegrants`, `roles`, `groups`                                                                                                | Authorization and sharing                                  |
| `configs`, `banners`, `mcpservers`                                                                                                                           | Tenant configuration                                       |
| `transactions`, `balances`, `adminbalanceoperations`                                                                                                         | Accounting                                                 |
| `agentqueuedturns`, `agentqueuedturnsequences`, `agenttriggerdeliveries`, `agenttriggerlanesequences`, `agenttriggeruserpurges`, `schedules`, `scheduleruns` | Background work                                            |

`refreshtokenbridges` uses explicit tenant filters rather than the plugin. The other 43 included
collections use the plugin. The following tenant-bearing collections are deliberately excluded
because an absent tenant has an existing global meaning:

| Exclusion           | Evidence and reason                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------ |
| `accessroles`       | `methods/accessRole.ts`: global permission definitions remain a fallback                               |
| `systemgrants`      | `schema/systemGrant.ts`: absence identifies a platform capability grant                                |
| `auditlogs`         | `schema/auditLog.ts`: absence identifies the platform audit chain; stamping would alter signed history |
| `skillsyncstatuses` | `models/skillSyncStatus.ts`: global YAML source statuses coexist with tenant overrides                 |

Models without `tenantId`, including app-wide skill sync credentials and ephemeral OpenID refresh
coordination, are outside the migration. The four excluded collections are read for tenant
conflicts and marked `[read-only]`; they are never stamped or projected through unique-index
backfill checks. The staging rehearsal must validate these intentional global fallbacks
before strict mode is enabled; physical file/blob paths and external vector/search stores are not
migrated by this CLI.
