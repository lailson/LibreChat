# Weekly resets and ledger repair

`createMethods(connection, { weekly: { resolvePolicy } })` receives a server-owned async policy resolver. The app wires it in `api/models/index.js` with `setWeeklyPolicyResolver(createWeeklyPolicyResolver(...))` at startup (`api/server/index.js`; the config service requires the models, so `api/models` cannot require it). The resolver (`packages/api/src/balance/policy.ts`) resolves the target user's role and tenant config the way the balance middleware does. Policy is never taken from an HTTP body.

## `resetWindow` contract

`resetWindow({ user, bar, actor, reason, operationId, expectedWindowStart? })` zeroes `weekly.used` of `general`, `premium` or `both` in the current window. It never changes `tokenCredits`, reservations or the next reset date.

- **Success:** `{ ok: true, replayed, value: receipt }`, where the receipt is `{ operationId, userId, bar, applied, actor, reason, windowStart, resetAt, resetsThisWeek }`. `applied: false` means the bar was already empty: the reset is recorded but consumes no allowance. `resetsThisWeek` is frozen in the marker, so a replay returns the same receipt.
- **Errors (stable, upper case):** `INVALID_BAR`, `USER_NOT_FOUND`, `WEEKLY_DISABLED`, `OPERATION_CONFLICT` (same operation ID with another bar, reason, actor or expected window), `RESET_LIMIT_REACHED` (`maxResetsPerWeek` applied resets in the window), `WINDOW_MISMATCH` (`expectedWindowStart` is not the current window, or a peer already opened the next window).
- **Operation IDs are scoped per user** (`user + operationId`). A group batch may reuse one ID across all of its members; each member gets its own receipt.
- **Idempotency:** an existing receipt answers first, before user, policy or window checks, from the ledger row, the current window marker in `weekly.resets`, or a marker retained in `pendingWeeklyResets`. `getWeeklyReset({ user, operationId })` reads the same three places.
- **No balance:** a user without a balance document gets a no-op ledger receipt and **no balance is created**, so a later `startBalance` provisioning is not pre-empted by a zero-credit document.
- The ledger row ID is derived from `(user, operationId)`, so concurrent first writes converge on one row. If the ledger write fails after the marker commits, the reset still succeeds and the repair job writes the row later.

## Repair job

`repairWeeklyResetTransactions({ user?, limit? })` is idempotent. `startWeeklyResetRepair` (`packages/api/src/admin/weeklyResetRepair.ts`) runs it at boot and every `balance.weekly.repairIntervalMinutes` (default 10; `0` or `balance.enabled: false` turns it off), in system context, only on the leader instance, without overlapping passes. Every repair write is an upsert keyed by the reset's transaction ID, so even an overlapping run cannot duplicate a row.

Reset markers are the durable source of truth. A ledger outage during rollover is logged without refusing admission; unrepaired markers move to private `pendingWeeklyResets` before the old window's reset history is cleared. Repair writes the original event timestamp with Mongoose timestamps disabled. No reset or credit mutation occurs during repair.

## Administrative route

`/api/admin/weekly-resets`, gated like `/api/admin/balance-adjustments` (`ACCESS_ADMIN`; `READ_BALANCES` to read, `MANAGE_BALANCES` to reset):

- `GET /capabilities` returns `{ version, weeklyEnabled, maxResetsPerWeek, timezone, windowStart, resetsAt }`;
- `POST /` with `{ operationId (UUID), userId, bar, reason (5–300 chars), expectedWindowStart?, actor?: { email } }` answers `201` (new) or `200` (replay) with the receipt plus `replayed`. Refusals are final 4xx with `{ code, error }`. A `503 OUTCOME_UNKNOWN` with `Retry-After` means "repeat the same body with the same operationId";
- `GET /:userId/:operationId` returns the receipt, or `404 OPERATION_NOT_FOUND`.

Every successful answer ensures one hash-chained `balance.weekly_reset` audit entry (category `balance`, the same chain as `balance.adjusted`) with the caller as actor and `operationId`, `bar`, `reason`, `applied`, `windowStart`, `resetAt`, `resetsThisWeek` and `onBehalfOf` as metadata, keyed by `weekly-reset:<userId>:<operationId>`. If the audit write fails, the route answers `503 OUTCOME_UNKNOWN` and the replay writes it.

The F5 spend collector must ignore `weekly-reset` (zero-valued audit entries).

## Settlement

Settlement uses ordinary Mongo updates, preserving DocumentDB compatibility. Pipeline updates are intentionally excluded. A weekly-only debit increments usage under a window filter; extra-credit splitting and reservation reduction add guards only for the fields read by that operation, and use array filters for the specific reservation. Unrelated document changes do not invalidate the charge. A multi-model batch calculates its bar and hold deltas in order and commits them in one guarded update, so a conflict cannot leave a successful prefix without its ledger. An exhausted conflict budget raises `WEEKLY_SETTLEMENT_CONFLICT` with no partial debit for that operation.
