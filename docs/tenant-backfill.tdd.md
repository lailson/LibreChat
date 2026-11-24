# Tenant backfill verification (task #357)

The operator journey is: inspect legacy counts without writes, stop all writers, stamp one
explicitly selected tenant in batches, and verify a repeat run changes nothing. A second tenant
is a blocking conflict, not an invitation to infer ownership. No production connection was used.

## Red → green

| Stage                 | Evidence                                                                                                                                                                                                 |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RED (`4055ac790e`)    | `jest src/migrations/tenantBackfill.spec.ts --runInBand --coverage=false` failed because `./tenantBackfill` did not exist; the same CLI test target failed because `../backfill-tenant-id` did not exist |
| GREEN (`c9b2dfeda6`)  | Same schema target: 14 tests passed; `npm run test:config -- --runInBand backfill-tenant-id`: 8 tests passed                                                                                             |
| Additional boundaries | Schema target expanded to 18 passing tests, covering malformed tenants, hashed string IDs, operational failure, final verification and a disconnected connection                                         |
| Coverage              | `jest src/migrations/tenantBackfill.spec.ts --runInBand --coverage --collectCoverageFrom=src/migrations/tenantBackfill.ts`: 100% statements, branches, functions and lines                               |

Commands for the TypeScript tests run from `packages/data-schemas` using the root-installed Jest
binary. Node 24 is used for builds and validation. The workspace's system Node 22 does not meet
the agents dependency's declared engine requirement.

## Guarantees

| Guarantee                                                                                  | Test                                                                                  |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Default dry-run performs no writes; absent and null tenants are counted                    | `tenantBackfill.spec.ts`, dry-run test; `config/__tests__/backfill-tenant-id.spec.js` |
| Execute updates all 44 included collections in batches and repeats with zero updates       | `tenantBackfill.spec.ts`, batched/idempotent test                                     |
| Seeded tenants A/B cause a preflight failure with zero writes, in dry-run and execute      | `tenantBackfill.spec.ts`, parameterized conflict test                                 |
| Missing/invalid tenant fails before Mongo connection                                       | CLI environment test                                                                  |
| New tenant-bearing models cannot silently escape classification                            | Schema inventory test against `createModels` and the isolation plugin marker          |
| User mutations require an invalidation callback and invoke it per batch                    | Schema invalidation tests                                                             |
| Empty strings/arrays are conflicts; string primary keys are hashed                         | Malformed-tenant test                                                                 |
| Report omits fixture emails/message text; entrypoint does not print a raw connection error | CLI output tests                                                                      |
| Post-preflight races yield a failed final verification                                     | Late legacy/conflict insertion test                                                   |

## Baseline encountered

The complete `packages/data-schemas` suite (`npm run test:ci -- --maxWorkers=2`) returned 1:
109 suites passed, one failed; 3,813 tests passed, one failed. The only failure was
`src/methods/tx.provider-cost.spec.ts:202`, reporting `BRL: cotação de 7d`.
`pricing/provider-costs.yaml` has `checked_at: '2026-11-15'` and a seven-day freshness limit;
the run occurred on November 22. `git diff 4055ac790e^ -- pricing/provider-costs.yaml
packages/data-schemas/src/methods/tx.provider-cost.spec.ts` is empty, proving both inputs are
unchanged from the task's starting revision. Pricing data was not refreshed or tests weakened
as part of this migration task. This is a pre-existing time-sensitive failure, not a green suite.

The coordinator explicitly authorized opening the PR with this baseline recorded, but requires
the merge to remain blocked while the data-schemas check is red. The BRL refresh belongs to the
owner's separate pricing decision; this PR does not change it.

`tsc --noEmit` in `packages/data-schemas` reports 32 existing errors in `methods/tx.ts`,
`methods/tx.spec.ts`, `methods/tx.provider-cost.spec.ts` and `methods/file.spec.ts` (duplicate
properties, optional-value handling and fixture typing). None is in the changed files; the four
files are unchanged from the starting revision. Scoped ESLint and `git diff --check` pass.

The complete config suite exits 0: 56 passed suites, one skipped; 241 passed tests, four skipped.
It emits a worker-teardown warning. A first one-worker run finished the same passing assertions
but remained open; it was terminated, then rerun with two workers to completion. The sensitive
error subprocess test initially hit its 15-second startup timeout under machine pressure; it now
allows 60 seconds for a real Node process to import the application dependencies.

The complete data-provider suite exits 0: 57 suites and 2,285 tests passed (one skipped).
The complete packages/api suite exits 0: 654 suites and 17,183 tests passed (four suites and
194 tests skipped by its normal configuration). The complete frontend suite passes 671 suites
and 9,032 tests (two suites and 93 tests skipped).
The final complete legacy API rerun exits 0: 278 suites and 5,944 tests passed (two suites and
19 tests skipped). Its first attempt was invalidated by rebuilding data-schemas while the suite
was running: `AssistantService.logging.spec.js` encountered `ENOENT` for `dist/index.cjs` during
the build's clean phase. The complete suite was repeated after the build, without concurrent
artifact changes, and passed; that preparation failure is not a repository baseline.

A final refactor removes a redundant count between each write cursor and the existing whole-run
verification. The focused integration target still passes all 18 tests with 100% coverage.

The required `npm run static-checks -- --against origin/dev` compared 6,060 files because that
reference is not the fork's integration branch. It was interrupted when available memory fell
below the 3,500 MiB guard; this run is not claimed as passing.
A second complete run against `origin/dev` examined 6,062 files and returned 1 for existing lint,
formatting and import-order findings outside this task's diff. No changed file appeared among
those findings.
`npm run static-checks -- --against origin/main` passed on the actual nine-file fork diff:
ESLint, Prettier, import sorting, package manifest validation and circular dependencies. Its four
optional slow checks were skipped by the command; typechecking and config tests were run separately
as described above.

Initial runtime limits included unbounded conflict samples and the application's best-effort
cache invalidator; the committee follow-up below tightens both boundaries. The offline
precondition remains essential and a migration is not atomic across batches/collections.
See the operational sequence and cache TTL requirement
in [tenant-backfill.md](tenant-backfill.md). Staging smoke tests and any production execution
remain the coordinator's rollout work.

## Committee follow-up (#330)

RED checkpoint `bfefa3a404` reproduces the review findings: the schema target had 11 failures
and 18 passing tests; the CLI target had nine failures and nine passing tests. The unique-index
fixtures demonstrate the actual `E11000` raised by the old write path before asserting that
preflight aborts without changing any collection. A further regression with distinct string
primary keys under a case-insensitive collation failed because grouping primary keys can merge
distinct documents. The final implementation deduplicates each document's multikey values
before grouping index keys, then fetches bounded identifier samples separately without grouping
primary keys. The complete package's DocumentDB guard caught unsupported operators in the first
implementation; these were replaced, without changing the compatibility guard.

The final focused schema target passes 39 tests. Coverage across `tenantBackfill.ts` and
`duplicates.ts` is 98.29% statements, 94.28% branches, 100% functions and 98.19% lines; the core
migration itself retains 100% in all four metrics. Running the target together with
`src/methods/documentdb.spec.ts` passes 111 tests. The CLI target passes 27 tests.

The added tests cover installed unique tenant indexes (roles, users, configs and files), partial
filters after stamping, sparse/multikey indexes, collation, bounded salted BSON identifiers,
read-only conflicts in all four excluded collections, safe collection/phase errors, and resuming
after the driver partially applies a batch. CLI tests reject invalid tenants and missing or
inconsistent Redis namespace configuration, preserve cache-independent dry-run, and verify
bounded duplicate output without indexed values.

Cache integration uses MongoMemoryServer, real Keyv and the real shared auth-cache invalidator;
JWT/OIDC variants and the reverse index are actually populated and evicted. A failed probe
prevents writes, and a swallowed deletion failure is detected by independent postcondition
reads. No local `redis-server` executable is available, so this does not certify a TCP Redis
deployment: matching the application's Redis URI/namespace and waiting at least five seconds
remain mandatory operator checks. The runbook now explicitly requires G2 before the first stack
because `seedDatabase` can recreate global roles/configs.

Final verification for this follow-up (Node 24, available memory above 3,500 MiB before suites):

| Command                                                                                                                                                                  | Result                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `jest src/migrations/tenantBackfill.spec.ts src/methods/documentdb.spec.ts --runInBand --coverage --collectCoverageFrom='src/migrations/{tenantBackfill,duplicates}.ts'` | 2 suites, 111 tests passed                                                                               |
| `npm run test:config -- --runInBand backfill-tenant-id`                                                                                                                  | 27 tests passed                                                                                          |
| `npm run test:ci -- --maxWorkers=2` in data-schemas                                                                                                                      | 109 suites and 3,834 tests passed; only the existing BRL freshness test failed (exit 1)                  |
| `npm run test:config -- --maxWorkers=2`                                                                                                                                  | 56 suites and 259 tests passed; one suite/four tests skipped; exit 0, with the existing teardown warning |
| `npm run build --workspace=@librechat/data-schemas`                                                                                                                      | Passed                                                                                                   |
| `tsc --noEmit` in data-schemas                                                                                                                                           | Same 32 baseline errors in four unchanged files; none in changed files                                   |
| `npm run static-checks -- --against origin/main`                                                                                                                         | All affected checks passed; four optional slow checks skipped                                            |

The BRL fixture and test, and all four files with baseline type errors, have an empty diff
against the pre-review head `6afa02e8a5911d2c8e6a13840458e86d82f9fccb`. The DocumentDB regression
from the first full run is fixed in this final full run; it is not treated as a baseline.
Merge remains blocked by BRL. Earlier monorepo-wide results above are historical evidence;
this follow-up reruns the focused targets and the two affected suites, not unrelated packages.
