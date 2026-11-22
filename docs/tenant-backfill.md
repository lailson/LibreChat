# Backfill legacy tenant IDs

This offline administrative CLI prepares an existing **single-tenant stack** for strict tenant
isolation (task #357, G1/G3; audit #358). It does not infer ownership in a shared database.
If any included collection contains another tenant, the entire preflight fails before writes.
Do not use this command to combine stacks or repair mixed-tenant data.

## Usage

Use the release image containing this CLI, or build `data-provider`, `data-schemas`, and `api`
from the repository root. Supply the stack's existing Mongo connection and Redis/cache environment
through the usual secret injection; do not paste connection strings into shell history.
`MONGO_URI` is required by the real CLI. No application models, indexes or collections are created
automatically. `LIBRECHAT_CLI_TENANT_ID` must be the stack's permanent tenant ID, typically its slug.
An absent, blank, invalid or `__SYSTEM__` tenant fails closed before connecting to Mongo.

```sh
LIBRECHAT_CLI_TENANT_ID=stack-slug npm run migrate:tenant-backfill
LIBRECHAT_CLI_TENANT_ID=stack-slug npm run migrate:tenant-backfill:dry-run
LIBRECHAT_CLI_TENANT_ID=stack-slug npm run migrate:tenant-backfill -- --execute --batch-size=500
```

The first two commands are identical dry runs. Only `--execute` enables writes. Unknown flags,
conflicting `--execute --dry-run`, and invalid batch sizes fail. Batch size defaults to 500 and
is an operational CLI option, independent of `librechat.yaml` and normal request behavior.

1. Rehearse on a disposable restoration and verify the collection counts.
2. Before applying to a stack, take a fresh backup and stop **all** its application replicas,
   jobs and other writers. Keep Mongo and the stack's Redis available. Use a one-shot admin
   container with the same secrets and network, rather than executing inside a stopped app.
3. Run dry-run, inspect counts, then run with `--execute`. Any conflict requires investigation;
   there is no override flag. Never delete or relabel conflicting records to make the check pass.
4. Require zero remaining legacy documents and zero conflicts. Run dry-run again: every count
   should remain zero except already-owned records, which are omitted from the report.
5. Run the separate tenant-index migration, then restart the applications with the intended
   strict-mode configuration and smoke-test existing conversations, files, agents, ACLs, prompts,
   marketplace categories, roles and balances.

This command neither deploys nor enables strict mode. A dry run may run with readers active, but
its counts are only a point-in-time observation. Applying while writers are active is unsupported:
the cross-collection preflight is not a transaction or a lock. The update predicate rechecks that
each selected document still has no tenant, and final verification detects remaining legacy rows
or new conflicts. An interrupted execution may have completed earlier batches; rerun safely after
resolving the cause. There is no automatic rollback or cross-collection atomicity guarantee.

User updates invoke the application's auth document cache invalidator after each batch, including
partially failed batches. Pass the same Redis settings as the application. Keep apps stopped for
at least the auth document cache TTL (currently five seconds) after the last write, even if cache
invalidation was unavailable; the existing invalidator handles failures without throwing them.
In-memory application caches disappear when the stopped processes restart. Do not restart old
processes with cached user documents or change Redis namespaces for the migration.

## Report and exit status

Each included collection reports `before / updated / after / conflicts`; absent collections
report zeros. Only BSON `null` and an absent field count as missing. Empty strings, arrays and
other malformed values are conflicts, not candidates for repair.

```text
mode=dry-run before / updated / after / conflicts
users: 12 / 0 / 12 / 0
```

Exit 0 means a successful dry-run without conflicts, or a completed execution with no missing
tenants or conflicts. Exit 1 means invalid input, a conflict, an operational failure or an
incomplete execution. A dry run intentionally leaves `after` equal to `before`.

Conflict output never prints document bodies, tenant values, names, emails or messages.
ObjectId primary keys are listed directly. String primary keys may contain user input, so they are represented as
`sha256:<hex>` instead of being printed verbatim; compare the SHA-256 of the stored key during
an authorized investigation. This adds conflict identifiers as required by the G1 implementation
brief; the earlier runbook's counts-only output proposal should be updated when referencing this
CLI. Treat identifiers as restricted operational metadata. Top-level failures print a fixed safe
message rather than a raw driver exception. The CLI silences the imported application logger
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
coordination, are outside the migration. Excluded collections are neither modified nor included
in the conflict preflight. The staging rehearsal must validate these intentional global fallbacks
before strict mode is enabled; physical file/blob paths and external vector/search stores are not
migrated by this CLI.
