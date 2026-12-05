# Weekly resets and ledger repair

`createMethods(connection, { weekly: { resolvePolicy, resolveInitialBalance } })` receives two server-owned async resolvers for the target user: its weekly policy and the fields its first admission would create a balance with (`buildInitialBalance`: `startBalance` and refill). The app wires them in `api/models/index.js` with `setWeeklyResetResolvers(createWeeklyResetResolvers(...))` at startup (`api/server/index.js`; the config service requires the models, so `api/models` cannot require it). The resolvers (`packages/api/src/balance/policy.ts`) read the target user's role and tenant config the way the balance middleware does. Nothing is taken from an HTTP body.

## `resetWindow` contract

`resetWindow({ user, bar, actor, reason, operationId, expectedWindowStart? })` zeroes `weekly.used` of `general`, `premium` or `both` in the current window. It never changes `tokenCredits`, reservations or the next reset date.

- **Success:** `{ ok: true, replayed, value: receipt }`, where the receipt is `{ operationId, userId, bar, applied, actor, reason, windowStart, resetAt, resetsThisWeek }`. `applied: false` means the bar was already empty: the reset is recorded but consumes no allowance. `resetsThisWeek` is frozen in the marker, so a replay returns the same receipt.
- **Errors (stable, upper case):** `INVALID_BAR`, `USER_NOT_FOUND`, `WEEKLY_DISABLED`, `OPERATION_CONFLICT` (same operation ID with another bar, reason, actor or expected window), `RESET_LIMIT_REACHED` (`maxResetsPerWeek` applied resets in the window), `WINDOW_MISMATCH` (`expectedWindowStart` is not the current window, or a peer already opened the next window).
- **Operation IDs are scoped per user** (`user + operationId`). A group batch may reuse one ID across all of its members; each member gets its own receipt.
- **Idempotency:** an existing receipt answers first, before user, policy or window checks, from the ledger row, the current window marker in `weekly.resets`, or a marker retained in `pendingWeeklyResets`. `getWeeklyReset({ user, operationId })` reads the same three places.
- **One claim, one document:** the marker push on the balance (`$ne operationId`, next slot free, window fence) is the operation's only claim. A user without a balance gets one **provisioned exactly as the first admission would** (same `upsertBalanceRecord`, same `buildInitialBalance`, `_id = user`, in the target's tenant), never a zero-credit record that pre-empts `startBalance`; with no `startBalance` configured, the record is the same zero-credit fallback admission uses. A concurrent admission and reset leave one balance.
- **Why no separate claim:** a claim stored elsewhere (a ledger row) cannot fence the balance write on a standalone Mongo without multi-document transactions; a stale claim owner could still apply after a takeover. Provisioning the balance first keeps decision and effect in one atomic update.
- **Window fixed at start:** the request's instant is taken before its first await, and its window from it. A request delayed past a rollover cannot reset the newer window: it replays an earlier receipt for the same id, or answers `WINDOW_MISMATCH`.
- **Receipt lookup order:** balance first, ledger second, and the ledger is read again after the balance read that precedes the marker push. A marker leaves the balance (rollover, repair) only after its ledger row is written, so a lookup can never miss both while the repair moves it.
- **Tenant:** every write of a reset (provisioning, marker, ledger) runs in the target user's tenant, whatever the caller's scope.
- **Ledger rows are immutable receipts:** the row ID is derived from `(user, operationId)` and written insert-only. A row the balance's tenant cannot see counts as a failed write, so the marker stays owed to the repair. If the ledger write fails after the marker commits, the reset still succeeds and the repair job writes the row later.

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

## Administrative read of one user's usage

`GET /api/admin/weekly-usage/:userId` (`ACCESS_ADMIN` + `READ_BALANCES`; `packages/api/src/admin/weeklyUsage.ts`) is the operations panel's read of one user's bars. It is read-only: it never creates a balance, never syncs the `weeklyLimit` snapshot and never rebuilds bars from transactions, so an administrative reset shows as the zeroed bar it produced. `GET /api/balance` stays the user's own percent-only projection and is not widened. A user of another tenant answers `404 USER_NOT_FOUND`, like a missing one.

The policy is resolved for the target user (role, id, tenant), and the answer is a closed union on `state`:

- `balance_disabled` and `weekly_disabled`: nothing else is returned;
- `no_balance`: the user has no balance record yet; `window` and `limits` only;
- `ok`: `window`, `limits`, `bars.{general,premium}` and `extra`.

`window` carries the resolved `timezone`, `weekday`, `hour`, `windowStart`, `resetsAt`, the stored `recordedWindowStart` and `rolledOver` (the stored window differs from the current one — an earlier week, or one opened under a since-changed reset rule — so its usage and holds count zero, exactly as admission compares `windowStart` by equality). Each bar reports `used` (settled), `reserved` (live holds of the current window, refreshed with `includeReservedCredits`), `limit`, `taken = used + reserved`, `pctUsed` and `pctTaken` (floored and **not** clamped, so above 100 means excess), `excess = max(0, taken − limit)` and `unavailable` (limit ≤ 0, percentages `null`). `limits.source` says whether `limit` is the user's snapshot or the policy base; `limits.current` is what the user's groups resolve to now (largest override per bar), `null` with `currentError: 'GROUPS_UNAVAILABLE'` when the group lookup fails — never zero — and `snapshotStale` says whether the next request will change the snapshot. `extra.available = max(0, tokenCredits − reservedCredits)` and applies to the general bar only, as in `balanceAdmission`. The effective policy is resolved with `failClosed`: when the principals or override lookup fails, the read answers `500 READ_FAILED` instead of presenting the base config as the target's policy. Read failures answer `500 READ_FAILED` without error text.

## Settlement

Settlement uses ordinary Mongo updates, preserving DocumentDB compatibility. Pipeline updates are intentionally excluded. A weekly-only debit increments usage under a window filter; extra-credit splitting and reservation reduction add guards only for the fields read by that operation, and use array filters for the specific reservation. Unrelated document changes do not invalidate the charge. A multi-model batch calculates its bar and hold deltas in order and commits them in one guarded update, so a conflict cannot leave a successful prefix without its ledger. An exhausted conflict budget raises `WEEKLY_SETTLEMENT_CONFLICT` with no partial debit for that operation.

## Admission of the agents a turn can invoke

Usage settles on the bar of the model that produced it (`usage.model`), not on the bar that admitted the turn. A turn admitted only by its primary agent could therefore grow an exhausted bar through another agent: a cheap primary with a premium subagent, handoff target (`edges`) or chain member (`agent_ids`) entered through the general bar while the premium bar kept growing without limit.

Admission now checks every bar the turn can reach, before the run starts:

- `collectReachableModels` (`packages/api/src/balance/reach.ts`) walks the primary and its handoff, chain and added-conversation agents (the `agentConfigs` that `discoverConnectedAgents` loads), and recursively their eager, lazy and graph subagents. Lazy subagent descriptors already carry their model, so the walk needs no extra read.
- `checkReachableBars` (`packages/api/src/middleware/checkBalance.ts`) classifies each model with the store's price key (`getValueKey`, as `reserve` does) and, for each bar other than the primary's, admits the same prompt priced at the first model of that bar. That is at most one extra reservation per turn. It is held with the turn's other reservations and released when the turn ends.
- Settlement debits each bar against that bar's own hold. `weeklyChargeContext(config, primary, connected)` records the turn's holds in `WeeklyCharge.barReservations` (`{ general?, premium? }`), and `settle` picks the hold of the debit's bar before falling back to `reservationId`. Without it, credits held by the extra general reservation looked reserved by someone else, so general overflow was booked to the exhausted bar instead of spending them.
- Lazy graph members are admitted with the metadata collected before the run. When the lazy parent is selected, each member reloaded from the store must still match that snapshot's `configId`; a member changed since (for example, moved to a premium model) is refused and its graph skipped, instead of running on a model the admission never saw.
- A refusal is the usual weekly payload with `connected: true`: `{ type, weekly: { bar, resetsAt, timezone, connected: true } }`. The client shows `com_error_weekly_<bar>_connected`, which says that an agent the chosen one invokes needs the exhausted bar.
- The chat flow (`BaseClient` with `AgentClient.getReachableModels`) and the Agents API runs (`createAgentRunBilling().admit({ agents })` from the OpenAI-compatible and Responses controllers) both apply it. The Agents API admits exactly the agents it runs (the primary and its handoff targets): it never discovers legacy chain members. A refused admission there frees its holds at once and the `402 insufficient_quota` body carries the same weekly payload under `error.details`.
- **Weekly limit off:** nothing changes. `checkReachableBars` returns before any read, and credits stay one pool admitted by the primary.

The check is an admission, not a cap: like the primary's bar, a reachable bar with any room left admits the turn, and the turn may overshoot it by its own usage.
