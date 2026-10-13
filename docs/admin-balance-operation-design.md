# Admin balance operations: design (v2)

Status: **v2, implemented.** v1 went to a three-model design review (GPT-6 Astra, GLM 5.3, Opus)
on 12/10. Verdict: "adjust, don't rethink"; I1, I5 and I7 hold, and design B was not wanted. The
review's decisions are in the section "Revisão de desenho 12/10" and are reflected throughout.

Scope: `POST /api/admin/balance-adjustments` and the data layer behind it
(`packages/data-schemas/src/methods/adminBalanceOperation.ts`). Goal: credit or debit a user's
balance **exactly once** per `operationId`, with a receipt that never lies, a ledger row for
every applied operation, and an audit trail written exactly once.

## 0. Constraints that shape everything

- **No multi-document transactions.** Production Mongo is standalone:
  `labschat-ansible/ansible/roles/labschat/templates/docker-compose.yml.j2:81` runs
  `mongod --auth` without `--replSet`. A one-node replica set needs a keyFile, `rs.initiate()`,
  a URI change and a maintenance window on five hosts; it stays out of scope. Everything below
  uses **single-document atomic updates only**.
- **Several processes may run the same code against the same database.** fiepi runs two apps on
  one Mongo. There is no leader: `packages/api/src/cluster/LeaderElection.ts` needs Redis, which
  not every tenant has. Every step must be safe when two processes run it at the same time.
- **The credit and the decision move together.** `tokenCredits` lives on the balance document, so
  the record that stops a second application (the marker) must live on that same document and
  change in the same update.

## (a) State model

**Operation** (`adminbalanceoperations`, `_id = operationId`). It is the source of truth for the
lifecycle and the receipt. Its fields:

```
state:        pending | applied | rejected | void
rejectCode:   INSUFFICIENT_BALANCE | BALANCE_INVALID | MARKER_LIMIT   (rejected only)
voidReason:   BALANCE_DELETED                                         (void only)
balanceId, user, userEmail, deltaCredits, reason, requestHash, requestedBy, onBehalfOf, replays[]
transactionId        pre-generated ObjectId; the ledger row's _id
balanceBefore/After  copied from the marker; null when not finite
decidedAt, finalizedAt, createdAt
ledgerDue            outbox flag: applied, ledger row not confirmed
auditDue             outbox flag: decision audit entry not confirmed
nextAttemptAt        sweeper scheduling (all three queues)
sweepFailures        consecutive sweeper failures (backoff exponent)
```

**Marker.** It is an entry in `balance.adminOps` (`select: false`), of the form
`{id, nonce, kind, code, delta, before, after, tx, at}`. It is the lock and the proof of the
decision. **It is never removed and never rewritten** (no compaction).

### Transitions

```
               ┌─ T1a decide-apply ──► marker(applied) ──┐
 (none) ─T0─► pending                                    ├─T2─► applied | rejected
               ├─ T1b decide-reject ─► marker(rejected) ─┘
               ├─ T1c cap full ─────────────────────────────► rejected (MARKER_LIMIT)
               └─ T3  balance document gone ────────────────► void (BALANCE_DELETED)
 applied ──T4──► ledgerDue = false
 applied | rejected | void ──T5──► auditDue = false
```

| # | Transition | Mongo write | Atomicity condition |
|---|---|---|---|
| G | gate (**new operation only**) | none; reads ceiling, balance switch, user, number of balance documents | not persisted: refusing is reversible |
| T0 | create | `Operation.create({_id: opId, state:'pending', ledgerDue:false, auditDue:false, nextAttemptAt: now+30s})` | unique `_id`; E11000 means joining the existing operation |
| T1a | apply | `Balance.updateOne(F_apply, [{$set:{tokenCredits: tc+Δ, adminOps: concat(adminOps, [marker(applied)])}}])` | `F_apply = {_id: balanceId, 'adminOps.id': {$ne: opId}, 'adminOps.<CAP-1>': {$exists:false}, tokenCredits: {$type:'number', $gte: Δ<0 ? max(-Δ, -B) : -B, $lte: B}}` with `B = MAX_SAFE_INTEGER − |Δ|` |
| T1b | reject | the same pipeline, without the credit move, marker `rejected` with code `INSUFFICIENT_BALANCE` when `tc` is in the domain, `BALANCE_INVALID` otherwise | `F_reject` = the same `_id`/`$ne`/cap clauses and `$or:[non-number, $nor:[tc ∈ [−B, B]], (Δ<0 ? tc < −Δ)]`: the exact complement of `F_apply` |
| T1c | cap full | `Operation.findOneAndUpdate({_id, state:'pending'}, {$set:{state:'rejected', rejectCode:'MARKER_LIMIT', auditDue:true, …}})` | only after a read shows the balance has no marker for `opId` and holds `CAP` markers. Markers are never removed, so the array stays full |
| T2 | finalize | `Operation.findOneAndUpdate({_id, state:'pending'}, {$set:{state: marker.kind, rejectCode, balanceBefore/After, decidedAt: marker.at, finalizedAt, ledgerDue: kind==='applied', auditDue:true}})` | `state:'pending'`: exactly one finalizer wins (I7) |
| T3 | void | `Operation.findOneAndUpdate({_id, state:'pending'}, {$set:{state:'void', voidReason:'BALANCE_DELETED', auditDue:true, …}})` | only after a read returns no balance with `_id = balanceId`. Balance `_id`s are ObjectIds and never reused, so no decision can ever land |
| T4 | ledger | `Transaction.create({_id: transactionId, tokenType:'credits', context:'admin-adjustment', rawAmount:Δ, rate:1, tokenValue:Δ})` (E11000 = already there), then `Operation.updateOne({_id, ledgerDue:true}, {$set:{ledgerDue:false}})` | unique `_id`; the flag is cleared only after the row is confirmed |
| T5 | audit | `recordAuditEntry({action:'balance.adjusted', idempotencyKey:'<opId>:decided', …}, {failClosed:true})`, then `Operation.updateOne({_id, auditDue:true}, {$set:{auditDue:false}})` | exactly once per key (I3); the flag is cleared only after the write |

A loser of T1c, T2 or T3 re-reads the operation and answers from the winner's state. If that
re-read fails, there is **no fabricated answer**: the request answers `OUTCOME_UNKNOWN` and the
sweeper converges the operation.

### Convergence of one pending operation (POST and sweeper)

At most **3 rounds**. Each round:

1. Read the balance document `op.balanceId` (`+adminOps`), inside the operation's tenant.
2. If there is no document, run **T3**.
3. If a marker for `op._id` exists, run **T2** from it.
4. If `adminOps.length ≥ CAP`, run **T1c**.
5. Otherwise try **T1a**, then **T1b**, and go to the next round. A write error is logged, and the
   next round re-reads the marker; nothing is repeated blindly.

After 3 rounds without a final state the answer is `OUTCOME_UNKNOWN`; the operation stays pending
for the sweeper.

### Who runs what

- **The POST**:
  - **New operation:** G, then T0, convergence, then T4 and T5 inline for its own operation (best
    effort; a failure leaves the flag for the sweeper).
  - **Existing operation:** answers from itself. A pending one converges; a final one completes
    its own outbox. It **never** runs housekeeping for other operations.
- **The sweeper** (`startAdminBalanceSweep`, next to `startExpiredFileSweep`): one tick at boot,
  then every `BALANCE_ADJUST_SWEEP_INTERVAL_MS` (60 s; 0 disables). Ticks never overlap within a
  process. It runs three queues in order, `pending`, then `ledgerDue`, then `auditDue`:
  - **Selection:** each queue takes items with `nextAttemptAt ≤ now`, sorted by `nextAttemptAt`,
    at most 50 per queue per tick. The batch is **global for the database**: one process serves
    one tenant database in this fleet, and the tenant plugin is bypassed only by `runAsSystem` for
    the selection.
  - **Tenant:** each item's reads and writes, the balance read included, run inside
    `tenantStorage.run({tenantId: op.tenantId})`.
  - **Failure:** a failing item gets `nextAttemptAt = now + min(30 s · 2^(failures−1), 15 min)`
    and `sweepFailures + 1`, and the next item goes on. One poisoned item never blocks the
    others.
  - **Visibility:** after each queue, a `warn` reports the age of the oldest item still in it
    when that age exceeds 60 s.
  - **Indexes:** partial indexes on `{state:'pending'}`, `{ledgerDue:true}` and `{auditDue:true}`,
    each combined with `nextAttemptAt`.

## (b) Invariants

**I1. A delta is applied at most once, by structure.** A credit moves only inside T1a. T1a's filter
requires the marker `opId` to be absent, and T1a writes that marker in the same single-document
update. Markers are never removed or rewritten. Hence after the first T1a or T1b for `opId`, no
T1 for `opId` can ever match again. No clock is involved.

**I2. Every operation reaches a final state without the client.** The gate runs only before T0, so
nothing after insertion consults deployment state. From `pending`, the convergence ends in T2,
T1c or T3, or leaves the operation pending for a later try. The sweeper retries pending items
past the grace period on every tick, with per-item backoff, so one item cannot starve the
others. The `ledgerDue` and `auditDue` flags converge the same way.

**I3. Audit is exactly once.** `auditDue` is set by the same write that finalizes (T1c, T2, T3)
and is cleared only after `recordAuditEntry` returns. The entry carries
`metadata.idempotencyKey = '<opId>:decided'`. Inside the audit log's append loop, after reading
the chain tail, the writer looks the key up and returns the existing entry if there is one. Two
writers with the same key race for the same `seq`. The loser's E11000 sends it back into the loop,
where it now finds the winner's entry. Only an E11000 whose `keyPattern` contains `seq` is
retried; any other duplicate is a real error.

**I4. Every applied operation has its ledger row.** The row exists only for `applied` (it is
written only from `state:'applied'`, which comes only from an applied marker), at most once
(unique `_id = transactionId`). `ledgerDue` stays true until the row is confirmed, and the sweeper
retries it. **Weaker guarantee, by decision:** if the balance document is deleted after T1a and
before T2 (user deletion), the operation becomes `void` and gets no ledger row; `void` says
"unknown". Recorded alternative: logical deletion of balances (a `deletedAt` instead of a delete)
would let T2 run against a deleted balance. It is not implemented now.

**I5. The receipt never says "nothing changed" when something changed.**

- `rejected` comes only from a rejected marker (the balance's own record that this update did not
  move it), or from T1c, where no decision can ever land.
- `void` says the outcome is unknown.
- Gate refusals persist nothing.
- `balanceBefore`/`balanceAfter` come only from the marker, and are `null` when not finite.

**I6. The marker array is bounded.** Both decision filters require `'adminOps.<CAP-1>'` to be
absent, so no write grows the array past `CAP`. `CAP` comes from `BALANCE_ADJUST_MARKER_CAP`
(default 1000; a full array of uncompacted markers is about 200 KB, inside the 16 MB document
limit). At the cap the operation is a final `MARKER_LIMIT` rejection, and the operator calls
support. **Removing markers is forbidden:** it would reopen I1 for any request still alive.

**I7. One finalizer.** Every transition out of `pending` is filtered on `state:'pending'`.

**Numeric domain.** Credits move in integers (a non-integer Δ is a 400). T1a requires
`|tokenCredits| + |Δ| ≤ Number.MAX_SAFE_INTEGER`, which also excludes NaN and ±Infinity. Outside
that domain the operation is rejected with `BALANCE_INVALID` and the balance is left untouched.

## (c) The eight findings of round 4

| # | Sequence that broke an invariant | Fix in v2 |
|---|---|---|
| 1 | A pending operation without a marker, re-gated after balance was switched off, stayed pending forever, with the client looping on 4xx (I2) | The gate runs only before T0; insertion is the commitment |
| 2 | `auditRecorded` claimed before the write: a crash lost the entry, a lost acknowledgement duplicated it (I3) | Outbox flag cleared after the write, plus the idempotency key checked inside the append loop |
| 3 | A balance applied then deleted was recorded `BALANCE_REPLACED` ("nothing changed") (I5) | `void` / `BALANCE_DELETED`. Removed `BALANCE_REPLACED`/`BALANCE_REMOVED` and the "marker on another balance" lookup |
| 4 | The double-application guard depended on `finalizedAt + 24h` (I1) | Markers are permanent, bounded by `CAP` |
| 5 | An applied operation whose finalization failed stayed pending without a ledger row if nobody retried (I2, I4) | T2 does not wait for the ledger (`ledgerDue`), and the sweeper converges pending operations |
| 6 | `maintain()` put other operations' work in front of the response | No housekeeping in the request; the sweeper does it |
| 7 | A marker on another balance was never pruned (I6) | Moot: markers are written only on `op.balanceId` and never pruned |
| 8 | A dead `op.ledgerRecorded` branch in `finalize` | Removed; the ledger state is `ledgerDue` |

## Revisão de desenho 12/10

The three reviewers agreed on "adjust, not rethink". Decisions taken, not to be reopened:

1. **No marker compaction.** The full marker is about 200 KB at the cap. Dropping compaction
   removes one write, the "marker without kind" case, and the crash gap between T2 and the
   compaction.
2. **No marker archiving in this version.** Archiving "with the route stopped" reopens double
   application, because the sweeper and a paused POST stay alive. `MARKER_LIMIT` is final and
   tells the operator to call support. `CAP` is configurable per deployment (default 1000).
   Removing markers is forbidden. Future work: a persistent generation number checked in the
   decision writes.
3. **Exactly-once audit** via the idempotency key checked inside the append loop, with the seq
   E11000 distinguished by `keyPattern`.
4. **Fair sweeper:**
   - `nextAttemptAt` with exponential backoff (capped at 15 min);
   - `nextAttemptAt` ordering, and partial indexes per queue;
   - an oldest-age `warn`;
   - a global batch, with per-operation tenant context.
5. **Numeric domain:** integer deltas, and `|tc| + |Δ| ≤ MAX_SAFE_INTEGER` in `F_apply`; outside it,
   `BALANCE_INVALID`.
6. **Ledger and deletion:** the weaker guarantee in I4. Logical deletion of balances is recorded
   as an alternative, not implemented.
7. **Contract:**
   - 503 with `Retry-After` for an operation that is persisted but undecided;
   - 409 `OPERATION_CONFLICT` for a different payload under the same id;
   - 409 `OPERATION_VOID`;
   - 409 `MARKER_LIMIT`;
   - `ledgerRecorded:false` is a success.

   Three decision rounds.
8. **Removed:**
   - the `$pull`;
   - the fabricated result after a lost finalization with a failed re-read (now 503, and the
     sweeper converges);
   - `settleAttempts` and the nonces;
   - `BALANCE_REPLACED`/`BALANCE_REMOVED`.
9. **Extra tests:**
   - `F_apply`/`F_reject` complementarity;
   - balance `_id` never reused;
   - mandatory mutations: `$ne`, the flag cleared before the write, and E11000.

## (d) What was removed

- marker pruning, `finalizedAt` retention, `MARKER_RETENTION_MS`, and compaction;
- `maintain()` and every housekeeping call in the request path;
- `settleAttempts`, `settleAttemptNonces`, `MAX_SETTLE_ATTEMPTS`, `LedgerWriteError`, the
  `Transaction.exists` check, and the "closed unrecorded" state;
- the `balance.ledger_recorded` audit action;
- `resolveMissingBalance`, the "marker on another balance" lookup, `BALANCE_REPLACED` and
  `BALANCE_REMOVED`;
- the `auditRecorded` claim;
- the gate on existing operations;
- the fabricated result after a lost finalization.

## (e) Tests: invariant → test

All in `packages/data-schemas/src/methods/adminBalanceOperation.spec.ts` (44 tests, standalone
MongoMemoryServer) unless noted.

| Invariant | Tests |
|---|---|
| I1 | "two requests that both read no marker decide once" (barrier); "a POST and the sweeper behind a barrier decide once"; lost acknowledgement; ten simultaneous requests; the 200-round race against `updateBalance`; "markers are never removed" |
| complements | "every balance matches exactly one filter", a matrix of 14 values × 6 deltas; "neither matches once the marker exists or the cap is full" |
| domain | null, NaN on a credit and a debit, `2^53` with Δ=+1, `−2^53` with Δ=−1: all `BALANCE_INVALID` and untouched |
| I2 | sweeper decides after a crash post-insert, even with balance off; a pending operation is not gated; gate refusals write nothing; a lost finalization with a failed re-read gives `OUTCOME_UNKNOWN`, then the sweeper converges; **50 poisoned items back off and the 51st converges**; exponential backoff |
| I3 | a failed audit write is retried once; a lost flag-clear acknowledgement is not written twice; **two concurrent sweepers write exactly one entry** (three, in fact); three finalizers give one entry |
| I4 | a failed ledger write is still a final receipt, and the sweeper writes one row; a lost flag-clear acknowledgement completes through E11000; no row for a rejection |
| I5 | deleted after the decision gives `void`, not rejected, and no ledger; **a recreated balance gets a new `_id`**; a debit above the balance; a debit to exactly zero |
| I6 | at the cap: `MARKER_LIMIT` and no growth; two operations racing for the last slot (barrier) |
| I7 | three finalizers: one winner, one row, one entry |
| tenant | the pipeline update is scoped; a swept operation runs in its own tenant (balance read and ledger row) |

**Mandatory mutations** (applied by script, then reverted). Each one fails the suite:

| Mutation | Tests that fail |
|---|---|
| drop `'adminOps.id': {$ne}` | barrier POST×POST, barrier POST×sweeper, complements with the marker, three finalizers |
| clear `auditDue` before the audit write | "an audit write that fails is retried by the sweeper, once" |
| treat the ledger E11000 as an error | "a row written but whose flag clear was lost is completed through E11000" |
| drop the audit key check (extra) | "not written twice", "two concurrent sweepers write exactly one entry" |

Route and handler:

- `packages/api/src/admin/balanceAdjustments.spec.ts` covers status per code, `Retry-After` on
  every 503, `OPERATION_VOID`, `MARKER_LIMIT`, `ledgerRecorded:false` as 201, and the gate before
  insertion.
- `balanceAdjustmentsSweep.spec.ts` covers boot tick, interval, no overlap, a failing tick, and
  disabling.
- `api/server/routes/admin/__tests__/balanceAdjustments.spec.js` (real Mongo) covers:
  - a persisted pending operation converges with balance off;
  - 503 + `Retry-After`, then convergence;
  - `void` on the first answer and on replay;
  - `ledgerRecorded:false` as success;
  - plus the capability gates and the canary script.

## How the client uses it

`POST /api/admin/balance-adjustments`, with `ACCESS_ADMIN` + `MANAGE_BALANCES`:

```jsonc
{
  "operationId": "uuid generated by the client, once per intended adjustment",
  "userId": "ObjectId",             // or "email", exactly one of the two
  "deltaCredits": -5000,            // non-zero integer, |Δ| ≤ GET /capabilities → maxDeltaCredits
  "reason": "5 to 300 characters",
  "actor": { "email": "operator@…", "name": "…" }   // optional, informative
}
```

1. **Generate the `operationId` once** and keep it until a final answer. Every retry sends the
   same body with the same id. A new id is a new adjustment.
2. Read the answer:

   | Status | Meaning | What to do |
   |---|---|---|
   | `201` | applied now | done |
   | `200` + `replayed:true` | applied earlier (a repeat) | done |
   | `201`/`200` with `ledgerRecorded:false` | applied; the ledger row is still being written | done, it is a success; the server finishes the row |
   | `422 INSUFFICIENT_BALANCE` | rejected for good; the balance did not move | do not retry this id |
   | `409 BALANCE_INVALID` / `MARKER_LIMIT` | rejected for good | do not retry; `MARKER_LIMIT` means calling support |
   | `409 OPERATION_VOID` | the balance was deleted; the outcome is unknown and moot | do not retry |
   | `409 OPERATION_CONFLICT` | this id was used with another user, delta or reason | fix the client: generate a new id for a new adjustment |
   | `409 BALANCE_DISABLED` / `BALANCE_NOT_INITIALIZED` / `MULTIPLE_BALANCES`, `400 DELTA_ABOVE_CEILING`, `404 USER_NOT_FOUND` | refused before anything was written | fix the cause; the same id can be used again |
   | `503 OUTCOME_UNKNOWN` + `Retry-After` | recorded but not decided yet | wait `Retry-After` seconds, repeat the **same** request |
   | network error, timeout, other 5xx | unknown | repeat the **same** request |

3. **Every final answer is final on replay**: a rejected or void operation answers the same status
   every time, and an applied one answers `200` with `replayed:true`.
4. `GET /api/admin/balance-adjustments/:operationId` (`READ_BALANCES`) returns the receipt. It
   never writes. A `pending` operation converges by repeating the POST, or on its own through the
   sweeper.
5. `GET /api/admin/balance-adjustments/capabilities` returns `{version, balanceEnabled,
   maxDeltaCredits}` and is the support probe.

Receipt: `{operationId, state, user{id,email}, deltaCredits, reason, requestedBy, onBehalfOf,
replays[], balanceBefore, balanceAfter, transactionId (applied only), ledgerRecorded, rejectCode,
voidReason, createdAt, decidedAt}`, plus `replayed` on the POST.

Deployment settings: `BALANCE_ADJUST_MAX_CREDITS` (default 100,000,000),
`BALANCE_ADJUST_MARKER_CAP` (default 1000), `BALANCE_ADJUST_SWEEP_INTERVAL_MS` (default 60000; 0
disables the sweeper).
