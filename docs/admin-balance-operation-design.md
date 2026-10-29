# Admin balance operations: design (v2)

Status: **v2, implemented.** v1 went to a three-model design review (GPT-6 Astra, GLM 5.3, Opus)
on 12/10. Verdict: "adjust, don't rethink"; I1, I5 and I7 hold, and design B was not wanted. The
review's decisions are in the section "Revisão de desenho 12/10" and are reflected throughout.

**Base and release:** the fork's **0.7.x** line (LibreChat 0.8.8, merged in #113). This work
ships as **0.7.2**. It was written on 0.6.x (LibreChat 0.8.7) and rebased on 13/10; see "Rebase
onto 0.7.x".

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
- **No aggregation-pipeline updates.** `packages/data-schemas/src/methods/documentdb.spec.ts`
  scans the whole backend and refuses them (Amazon DocumentDB rejects them). Its rule: "the fix
  is a compatible rewrite, not an exception list". Every write below is a plain update document.
- **Reservations (0.8.x).** Chat requests hold credits in `balance.reservations` and keep their
  sum in `reservedCredits` (`select:false`); `reserveBalance` admits against
  `tokenCredits − reservedCredits`. A debit must see the same available balance (see T1a).
- **Index builds go through `buildIndexWithRetry`.** The 0.8.8 DocumentDB guard refuses any raw
  `createIndex`/`createIndexes`/`syncIndexes` outside the retry helper.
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
balanceId, user, userEmail, deltaCredits, reason, requestHash, requestedBy, onBehalfOf
replayLog            { <hash(caller, origin)>: {requestedBy, onBehalfOf, at, lastAt, count} }
transactionId        pre-generated ObjectId; the ledger row's _id
balanceBefore/After  copied from the marker; null when not finite
decidedAt, finalizedAt, createdAt
ledgerDue            outbox flag: applied, ledger row not confirmed
auditDue             outbox flag: decision audit entry not confirmed
pendingNextAt / pendingFailures / pendingDueSince   sweeper scheduling, one set per queue:
ledgerNextAt  / ledgerFailures  / ledgerDueSince    *NextAt = earliest next attempt,
auditNextAt   / auditFailures   / auditDueSince     *Failures = backoff exponent (reset when
                                                    that queue succeeds), *DueSince = when the
                                                    item entered the queue (age alert)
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
| T1a | apply | read `tc` and `rc` (`reservedCredits`); when `decisionFor(tc, Δ, rc)` is *apply*: `Balance.updateOne(F, {$set:{tokenCredits: tc+Δ}, $push:{adminOps: marker(applied, before tc, after tc+Δ)}})` | compare-and-set: `F = {_id: balanceId, 'adminOps.id': {$ne: opId}, 'adminOps.<CAP-1>': {$exists:false}, tokenCredits: tc}`. On a **debit**, also `rc` in its domain `R` (missing, or a safe number by the same `$type` clauses as `tc`) and the room the decision saw: `$or: [{reservedCredits: {$exists: false}}, {reservedCredits: {$lte: tc − |Δ|}}]`, the same shape as `reserveBalance`. Expired reservations are pruned before the read that decides (see "Reservations"). A reservation taken in between makes it miss, and a released one does not. A miss re-reads |
| T1b | reject | the same compare-and-set with only `$push: {adminOps: marker(rejected)}`: `INSUFFICIENT_BALANCE` (in domain, debit above `tc`), or `BALANCE_INVALID` with `before/after: null` when `tc` is outside the domain, where `F` pins the class instead of the value: `$nor:[{tc: D}]` | the same `$ne`/cap clauses. `B = MAX_SAFE_INTEGER − |Δ|`. **Domain `D`** = `{$and: [{$or: [{tc: {$type:'double'}}, {tc: {$type:'int'}}, {tc: {$type:'long'}}]}, {$nor: [{tc: {$type:'array'}}]}, {tc: {$gte: −B, $lte: B}}]}`, the same set that `lean()` reads as a finite JS number with `|tc| ≤ B`. The in-domain compare-and-set is `{$and: [{tc: value}, …the same type clauses]}`. Decimal128, arrays, objects, strings, null, NaN and ±Infinity are outside on both sides. `decisionFor` gives every observed value exactly one decision. On a debit an `rc` outside `R` under a readable `tc` is `BALANCE_INVALID` too, with `before/after: tc`: `F` pins that `tc` exactly plus `$nor:[R]`. Each class pins only itself, so a state that moved to the other class misses and is re-read |
| T1c | cap full | `Operation.findOneAndUpdate({_id, state:'pending'}, {$set:{state:'rejected', rejectCode:'MARKER_LIMIT', auditDue:true, …}})` | only after a read shows the balance has no marker for `opId` and holds `CAP` markers. Markers are never removed, so the array stays full |
| T2 | finalize | `Operation.findOneAndUpdate({_id, state:'pending'}, {$set:{state: marker.kind, rejectCode, balanceBefore/After, decidedAt: marker.at, finalizedAt, ledgerDue: kind==='applied', auditDue:true}})` | `state:'pending'`: exactly one finalizer wins (I7) |
| T3 | void | `Operation.findOneAndUpdate({_id, state:'pending'}, {$set:{state:'void', voidReason:'BALANCE_DELETED', auditDue:true, …}})` | only after a read returns no balance with `_id = balanceId`. Balance `_id`s are ObjectIds and never reused, so no decision can ever land |
| T4 | ledger | `Transaction.create({_id: transactionId, tokenType:'credits', context:'admin-adjustment', rawAmount:Δ, rate:1, tokenValue:Δ})` (E11000 = already there), then `Operation.updateOne({_id, ledgerDue:true}, {$set:{ledgerDue:false}})` | unique `_id`; the flag is cleared only after the row is confirmed |
| T5 | audit | `recordAuditEntry({action:'balance.adjusted', idempotencyKey:'<opId>:decided', …}, {failClosed:true})`, then `Operation.updateOne({_id, auditDue:true}, {$set:{auditDue:false}})` | exactly once per key (I3); the flag is cleared only after the write |

A loser of T1c, T2 or T3 re-reads the operation and answers from the winner's state. If that
re-read fails, there is **no fabricated answer**: the request answers `OUTCOME_UNKNOWN` and the
sweeper converges the operation.

**Unexpected failures, on either side of T0.**

- A failure before this request reached the server with a write (the gate, `getAppConfig`, the
  user lookup, the balance count) answers `SERVICE_UNAVAILABLE`: **this request** recorded
  nothing. An earlier request with the same id may have recorded the operation, so the client
  repeats with the **same** `operationId`, never a new one.
- `mayHaveWritten` becomes true only once `Operation.create` reached the server. A Mongoose
  `ValidationError` or `CastError` is raised on the client side before any write, so it answers
  `400 INVALID_REQUEST` with the invalid `field`.
- A failure from the insert on answers `OUTCOME_UNKNOWN`: the operation is, or may be, recorded
  and is not decided; repeat, and the sweeper also converges it.
- Both 503s carry `Retry-After`.

### Convergence of one pending operation (POST and sweeper)

At most **3 rounds**. Each round:

1. Read the balance document `op.balanceId` (`+adminOps`), inside the operation's tenant.
2. If there is no document, run **T3**.
3. If a marker for `op._id` exists, run **T2** from it (with the marker rule below).
4. If `adminOps.length ≥ CAP`, run **T1c**.
5. Otherwise write the decision the read implies (T1a or T1b, a single compare-and-set).
   - If `modifiedCount === 1`, this call decided: finalize at once (T2) from the marker it just
     wrote, in any round, the last one included (with the marker rule below).
   - A miss means the balance moved, so the next round re-reads.
   - A write error is logged and the next round re-reads the marker; nothing is repeated
     blindly.

After 3 writes without a final state, one more read picks up a marker if one landed. Otherwise
the answer is `OUTCOME_UNKNOWN`, and the operation stays pending for the sweeper.

**The marker rule (one rule for every path).** Whenever the operation's marker is on the balance,
whoever wrote it and by whatever path (this call's write, another call's, a client replay, the
sweeper), T2 is attempted: 3 times with 50 ms and 200 ms waits in a client call, once per item
in the sweeper. If T2 still fails, the answer is built from the marker (`operationFromMarker`,
with the same `markerFields` as T2): state, before/after, `decidedAt`, `ledgerRecorded:false`.
The operation stays `pending` in the database and the sweeper finalizes it. Two conditions apply:

- **this call wrote the marker** (its nonce), or
- **a re-read confirms the operation is still `pending`.**

Otherwise T2 may have lost to another finalization, possibly T3 (`void`). If the re-read finds a
final state, that state is the answer. If the re-read fails, the answer is `OUTCOME_UNKNOWN`.
Without a marker, `OUTCOME_UNKNOWN` is the only answer when no decision could be made.

**Stuck, not terminal.** An operation whose sweeps keep failing is **reported, never closed
without a decision by the domain**.

- **Reason:** each failed sweep records the **real** error (the failing T2 or decision write) in
  `<queue>LastError`: the error code and the message truncated to 200 characters. A duplicate-key
  error (code 11000, or a message matching `E11000`/`dup key`) never carries its key values. The
  field is unset when that queue succeeds.
- **Transition to stuck:** at `PENDING_ALERT_TICKS` (20) failed sweeps the operation gets
  `stuckSince` (index `stuckSince_exists_1`, partial on `$exists`, for `make status`). The error log, with its id, real
  failure count and last reason, is written **once**: on that transition, and only after
  `stuckSince` was stored.
- **Afterwards:** it keeps being retried with backoff. `stuckSince` is unset when it settles,
  or an operator closes it (see "Closing a stuck operation by hand").

*Removed in round 8:* a forced `BALANCE_INVALID` rejection (T1t) after 20 failed sweeps. It could
refuse a legitimate credit: `pendingFailures` counts any failure (Mongo down, tenant issues), and
the forced write skipped the domain check. Once round 7 made out-of-domain balances rejected at
once by the complementary filter, the terminal had nothing left to catch.

### Who runs what

- **The POST**:
  - **New operation:** G, then T0, convergence, then T4 and T5 inline for its own operation (best
    effort; a failure leaves the flag for the sweeper).
  - **Existing operation:** answers from itself. A pending one converges; a final one completes
    its own outbox. It **never** runs housekeeping for other operations.
- **The sweeper** (`startAdminBalanceSweep`, next to `startExpiredFileSweep`): one tick at boot,
  then every `BALANCE_ADJUST_SWEEP_INTERVAL_MS` (60 s; 0 disables). Ticks never overlap within a
  process. It runs three queues in order, `pending`, then `ledgerDue`, then `auditDue`, each on its
  own fields:
  - **Selection:** each queue takes items with `<queue>NextAt ≤ now`, sorted by that field, at
    most 50 per queue per tick. The batch is **global for the database**: one process serves one
    tenant database in this fleet, and the tenant plugin is bypassed only by `runAsSystem` for the
    selection.
  - **Tenant:** each item's reads and writes, the balance read included, run inside
    `tenantStorage.run({tenantId: op.tenantId})`.
  - **Failure:** a failing item gets
    `<queue>NextAt = failure time + min(30 s · 2^(failures−1), 15 min)` and `<queue>Failures + 1`,
    and the next item goes on. The delay counts from the moment of the failure, not from the start
    of the tick. A success of that queue resets `<queue>Failures` to 0. One poisoned item never
    blocks the others, and a failing ledger never delays the audit of the same operation.
  - **Visibility:** after each queue, a `warn` reports the age of the oldest item, measured from
    `<queue>DueSince` (when it entered the queue), when that age exceeds 60 s.
  - **Indexes:** two partial indexes per queue, `{<flag>, <queue>NextAt}` for selection and
    `{<flag>, <queue>DueSince}` for the age alert (`<flag>` is `state:'pending'`, `ledgerDue:true`
    or `auditDue:true`). Both queries are pinned with `hint`, because the two indexes share a
    prefix and the planner could otherwise pick one that sorts in memory.
  - **Index safety:** the sweeper creates its indexes explicitly (`syncIndexes` inside
    `buildIndexWithRetry`, awaited) at
    the start of the first tick. `autoIndex` may be off (`MONGO_AUTO_INDEX=false`) or still
    building at boot. A failure is logged and retried on the next tick. If a hinted query is
    still refused, the query runs again without `hint` and logs a `warn`.
  - **Isolation:** each queue and each step is wrapped. A failing selection ends only that
    queue (`log.error`, reported as `error: true`), and the next queue still runs. A failing
    item backs off and the next item goes on. The age query never fails anything. The selection
    and age queries are built separately, so one's failure never reaches the other.

## (b) Invariants

**I1. A delta is applied at most once, by structure.** A credit moves only inside T1a. T1a's filter
requires the marker `opId` to be absent, and T1a writes that marker in the same single-document
update. Markers are never removed or rewritten. Hence after the first T1a or T1b for `opId`, no
T1 for `opId` can ever match again. No clock is involved.

The compare-and-set on `tc` alone is not enough. A stale request that read `tc`, while the
balance moved and later came back to `tc` (ABA), would match on value. The `$ne` clause is what
stops it, and the ABA test is its sensor.

**I2. Every operation converges, or is marked stuck with an alert, without the client.**

- The gate runs only before T0, so nothing after insertion consults deployment state.
- From `pending`, the convergence ends in T2, T1c or T3, or leaves the operation pending for a
  later try.
- The sweeper retries pending items past the grace period on every tick, with per-item
  backoff, so one item cannot starve the others. The `ledgerDue` and `auditDue` flags converge
  the same way.
- An operation that fails 20 sweeps in a row is marked `stuckSince` with one error log, and is
  closed either by the sweeper, once the cause passes, or by hand with the procedure below. It
  is never closed by a forced decision.

**I3. Audit is exactly once.** `auditDue` is set by the same write that finalizes (T1c, T2, T3)
and is cleared only after `recordAuditEntry` returns. The entry carries
`metadata.idempotencyKey = '<opId>:decided'`. Inside the audit log's append loop, after reading
the chain tail, the writer looks up **this action and this key** and returns the existing entry
if there is one. The lookup is scoped by action, so another action carrying the same key cannot
suppress this one. Outcomes: `success` for applied, `denied` for rejected, `unknown` for void. Two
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
absent, so no write grows the array past `CAP`.

- **`CAP` is a code constant, `MARKER_CAP = 1000`, never configuration.** Two processes with
  different caps would disagree on the last slot: one would reject the operation with
  `MARKER_LIMIT` (T1c) while the other applies it (T1a), breaking I4, I5 and I6. `CAP` changes
  only by release, and **only upward**: a lower cap would let T1c reject operations whose
  markers already exist past the new limit.
- A full array of uncompacted markers is about 190 KB, inside the 16 MB document limit.
- **Known trade-off: markers live on the hot Balance document.** Every chat request writes that
  document (reservation, release, debit), and WiredTiger rewrites it whole, markers included.
  `adminOps` is `select:false`, so reads do not carry it. Measured on 13/10 (MongoMemoryServer
  standalone, WiredTiger, 2000 rounds per row, µs p50/p99; reservation and release as
  `reserveBalance`/`removeReservations` write them):

  | markers | document | read (projection) | reservation | release | debit `$inc` |
  |---|---|---|---|---|---|
  | 0 | 133 B | 796/1230 | 923/1421 | 823/1279 | 641/1067 |
  | 100 | 18.9 KB | 775/1084 | 972/1314 | 870/1174 | 643/873 |
  | 200 | 37.8 KB | 692/979 | 964/1273 | 863/1147 | 611/875 |
  | 500 | 94.5 KB | 707/892 | 1127/1336 | 1009/1241 | 678/867 |
  | 1000 | 189 KB | 724/929 | 1378/1623 | 1229/1712 | 727/951 |

  One marker is about 189 bytes. At 1000 a reservation write costs +0.45 ms at p50 (+49%) and a
  release +0.4 ms: about +1 ms per chat request, and 189 KB rewritten per write. **The cap stays
  at 1000.** The cost is real only at the cap, a user reaches it only after 1000 manual adjustments
  to that one balance, and a lower cap brings `MARKER_LIMIT`, a final
  refusal with no way back since markers are never removed, much sooner. At 200 the cost is
  within noise (≤ +0.05 ms), but a cap only goes up (above), so lowering it later is not an option:
  if heavy adjusters appear, the answer is a release that moves markers off the hot document, not
  a smaller cap. Re-measure the same table on any change of
  marker shape.
- At the cap the operation is a final `MARKER_LIMIT` rejection, and the operator calls support.
- **Removing markers is forbidden:** it would reopen I1 for any request still alive.

**I7. One finalizer.** Every transition out of `pending` is filtered on `state:'pending'`.

**Reservations.** A debit applies only when `tc ≥ |Δ|` and `tc − rc ≥ |Δ|`.

- **Domain of `rc`, with the same rigor as `tc`.** Missing counts as 0 (`{$exists: false}`, as
  upstream writes it). Otherwise `rc` must pass the same single-`$type` clauses, no array, and
  `0 ≤ rc ≤ MAX_SAFE_INTEGER`; in JS, `reservedAmount` accepts exactly the values `lean()` reads
  as such a number. An explicit `null`, a negative (it would add room the balance does not
  have), Decimal128, arrays, strings, NaN and ±Infinity are outside: a debit is `BALANCE_INVALID`
  at once, with a marker, never a loop. The marker and the receipt keep the `tc` observed
  (`before`), and the 409 points at the reservation (`field: 'reservedCredits'`, "The reserved
  credits on this balance are not a usable number"), not at the balance. Credits never depend on
  reservations.
- **Expired reservations are pruned first.** Before a debit decision, `converge` removes each
  expired reservation with the chat's own write (`removeReservations` in
  `methods/reservations.ts`, shared with `reserveBalance`), filtered on `$elemMatch` of id,
  amount and `expiresAt ≤ now`, once per convergence, then re-reads. A reservation that lives on
  still counts. **Expiry is judged by the system clock** (`new Date()`), not the injectable
  `clock()`: the chat writes `expiresAt` from real time, and a clock running ahead would release
  a live reservation. The manual close does the same (see "Closing a stuck operation by hand"),
  so the same state gives the same decision.
- **The prune never takes `rc` below 0** (follow-up of #111). The `bulkWrite` keeps upstream's
  `$pull` and `$inc` by −amount, now matched only while `rc` covers the amount. If one misses,
  each reservation gets a compare-and-set that, while `rc` is missing or a number below the
  amount, pulls it and sets `rc` to 0 (`max(0, rc − amount)` without reading `rc`), plus the
  `$inc` again; that round is repeated once, because a concurrent release between its two writes
  can make both miss. Decimal128 and arrays get the `$inc`, so the dry run, which cannot read
  them as numbers, plans the same. Before this, expired reservations worth more than `rc` (or `rc`
  missing) left `rc` negative: every later debit was `BALANCE_INVALID`, and the chat admitted
  against `tc − rc` with the negative counter as extra room. Clamping at 0 never widens the drift
  between `rc` and the reservations; reconciling `rc` with their sum is not done here.
- **A debit does not trust `rc` below its reservations.** Clamping at 0 can leave live
  reservations the counter no longer covers (`tc` 1000, `rc` 100, an expired 300 and a live 800:
  `rc` ends at 0 with 800 still held). On a debit that `tc` could cover, `rc` below the sum of the
  live `reservations` (or an amount that cannot be summed) is `BALANCE_INVALID` (`invalid: 'drift'`, 409 `field: 'reservedCredits'`), decided at every read,
  so a later convergence or a chat clamp that already zeroed the counter cannot let it through.
  The write pins what it saw (see the next item). Credits do not check it, and
  the chat keeps admitting against `tc − rc`. Expired reservations are left out (the prune's; a
  failed prune still decides on `rc`), and a debit above `tc` stays `INSUFFICIENT_BALANCE`.
- **An applied debit and a drift rejection pin the reservation state they read**: `tc`, the exact
  `rc` (or `{$exists: false}`), `reservations: {$size: N}` and an `$elemMatch` of id, amount and
  the side of the decision's `now` its `expiresAt` was on (live or expired), for each reservation
  read; a renewal that keeps a live one live does not cost a round. Equality, ranges and `$size`
  only, no `$expr`, so DocumentDB takes it. A missed write waits 20–40 ms before the next round. Any prune, release, renewal or admission between the read and the write makes it miss
  and re-read, within `MAX_DECISION_ROUNDS`; past them the operation stays `pending` for the
  sweeper, never applied on a state it did not see. Without it, a chat prune that clamped `rc` to
  0 and an admission of 100 between the read (`tc` 1000, `rc` 800, 800 live) and the write let a
  debit of 200 leave 800 for 900 held. The cost: a debit races every chat write on the balance,
  not just the ones that take its room.
- **A rejection caused by reservations** pins the absence of room (`$nor` of the room clause), so
  it cannot land after the reservation was released.
- **The decision records the reservation.** The marker keeps `reserved` and `available`
  (`tc − rc`) as read; the operation, the receipt (`balanceReserved`, `balanceAvailable`) and the
  audit metadata copy them. The 422 says "Debit exceeds the available balance (balance X,
  reserved Y)".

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
   tells the operator to call support. `CAP` was configurable per deployment here; round 5 made
   it a code constant (see I6). Removing markers is forbidden. Future work: a persistent generation number checked in the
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

## Review round 5 (code review of v2)

1. **`CAP` is a code constant** (see I6); `BALANCE_ADJUST_MARKER_CAP` is gone.
2. **`SERVICE_UNAVAILABLE` before T0, `OUTCOME_UNKNOWN` from the insert on.**
3. **Per-queue backoff fields**, reset on that queue's success, with per-queue partial indexes.
4. **Backoff counts from the failure.**
5. **Age alert from `*DueSince`**, through an index, without an in-memory sort.
6. **Identical retries aggregate.** Replays with the same caller (`requestedBy.id`) and origin
   (`onBehalfOf.email`) bump one entry's `count` and `lastAt`. A different caller or origin
   pushes a new entry (last 20 kept).
7. **A void operation is audited with outcome `unknown`.** This adds `unknown` to the upstream
   `AUDIT_OUTCOMES`, recorded in `CUSTOMIZATION_MAP.md`.
8. **The audit idempotency lookup is scoped by action**, and its index includes `action`.

## Review round 6

1. **Explicit sweeper indexes** before the first tick, and an unhinted fallback with a `warn`.
2. **Per-queue and per-step isolation**; the age query never fails anything.
3. **`mayHaveWritten` only after the insert reached the server**; schema rejections are
   `400 INVALID_REQUEST` with the field.
4. **`SERVICE_UNAVAILABLE` wording**: "this request recorded nothing; repeat with the SAME
   operationId", never "nothing was recorded"; the client never generates a new id after a 503.
5. **Atomic replay aggregation.** The pipeline form the review suggested is refused by the
   repo's DocumentDB guard, so the review's other option is used: one key per entry.
   `replayLog.<hash(caller, origin)>` gets `$inc count`, `$set lastAt`/`requestedBy`/`onBehalfOf`
   and `$min at` in one update. Two identical concurrent retries give one entry with count 2.
6. **The replay cut keeps the most recently active entries.** Past 20 sources, the least
   recently active are removed one by one, each with `$unset` filtered on its `lastAt` still
   being the value read. An entry bumped in between survives.

Found while fixing round 6: the decision write (T1) had been an aggregation-pipeline update since
the first commit. The DocumentDB guard missed it because the pipeline came from a function call.
T1 is now the compare-and-set above.

Also: the sweeper queries left the public methods (`adminBalanceSweepQueriesForTest` is
exported for the index test only).

## Review round 7

1. **The compare-and-set's `modifiedCount` is used.** A decision this call wrote is finalized
   at once, so a write in the last round no longer yields `OUTCOME_UNKNOWN`.
2. **One domain on both sides** (`D` above). A terminal T1t was added here and removed in round 8.
3. and 4. **Replay pruning has its own `try/catch`.** It removes an entry from the returned
   object only when its `$unset` matched.
5. **The key this call just wrote is never pruned.**

## Closing a stuck operation by hand

For whoever runs the deployment; no endpoint exists for this. **Do not write the filter by
hand.** `config/close-stuck-balance-operation.js` builds it with `planManualDecision`: the same
`decisionWrite` as the code, with `$ne`, the marker cap clause and the safe-type domain, and
`before`/`after` set to `null` on a `BALANCE_INVALID` rejection. Never remove a marker, and never
change `tokenCredits` outside that write.

The script looks the operation up as system, then reads, plans and writes inside the
operation's tenant (`tenantStorage.run`, or `runAsSystem` for an operation without one), so it
works under `TENANT_ISOLATION_STRICT`. It prints the operation it read (`pendingLastError`,
failed sweeps, `stuckSince`) and the reservation and available balance it saw. On a debit,
expired reservations do not count, as in the automatic convergence: `--apply` prunes them and
re-reads before deciding, and the dry run plans on the balance as it would read after the prune,
writing nothing.

1. **Find it:** `db.adminbalanceoperations.find({stuckSince: {$exists: true}})`. Read
   `pendingLastError`: it holds the real failure. Fix it first if it is infrastructure
   (permissions, disk, tenant); the sweeper then closes the operation on its own.
2. **Dry run:** `node config/close-stuck-balance-operation.js <operationId> <operator>`. It reads
   the operation and its balance, and prints one of three outcomes:
   - "balance was deleted": nothing to write; the next sweep closes it as `void`.
   - "the marker exists": nothing to write; the decision is made, and once the cause in
     `pendingLastError` is fixed the next sweep runs T2.
   - **a decision (applied, or rejected with its code), with the exact filter and update.**
3. **Write:** re-run with `--apply`. It writes only when `modifiedCount` is 1. Otherwise the
   balance moved or a marker appeared; run the dry run again. On a debit the write pins the
   reservations it read, so chat activity on the balance between the read and the write is enough
   to miss: repeat until it writes.
4. **Let the sweeper finish:** the next sweep finds the marker and runs T2. It unsets
   `stuckSince` and writes the ledger row (for applied) and the audit entry. Confirm with
   `db.adminbalanceoperations.findOne({_id: <operationId>}, {state: 1, ledgerDue: 1, auditDue: 1, stuckSince: 1})`.

## Merge review of 0.7.x (883d80ec1)

1. **`reservedCredits` has the domain of `tokenCredits`** (single `$type` clauses, no array, safe
   range, the same criterion in JS). Out of domain on a debit is `BALANCE_INVALID` with a marker.
2. **Expired reservations are pruned before a debit decision**, with the upstream conditional
   write, then re-read.
3. **Marker, receipt and audit keep `reserved` and `available`** at decision time; the 422 names
   both.
4. **`ensureIndexes` awaits `Operation.init()`** and passes `peerBuildDeadlineMs` (60 s) to
   `buildIndexWithRetry`. On timeout it logs and the queues run unhinted (the round-6 fallback).
5. **`closeStuckAdminBalanceOperation`** runs the manual procedure inside the operation's tenant;
   the script only calls it.
6. **The stale "Main (0.8.7)" comment in `decisionWrite`** is replaced.
7. **The write cost of `adminOps`** is measured and documented under I6; the cap stays at 1000.
8. **`roomForDebit` uses `{reservedCredits: {$exists: false}}`**, like upstream; an explicit
   `null` is out of domain (item 1).

## Last round before the merge (dd354e0f0)

1. **The manual close prunes expired reservations** before deciding (dry run: plans as if pruned).
2. **Unreadable reservations under a readable balance** keep the `tc` observed as `before`, pin it
   exactly in the write, and answer with `field: 'reservedCredits'`. `validStateFilter` became
   `creditsInDomain`: the "balance unreadable" class no longer includes "reservations
   unreadable".
3. **`closeStuckAdminBalanceOperation` returns the operation it read**; the script prints
   `pendingLastError`.
4. **A negative `reservedCredits` is out of the domain.**
5. **The prune judges expiry by the system clock**, chosen over the decision's `now` with a guard:
   one source of time for `expiresAt`, written and read, with nothing to guard.
6. **A failed index build is retried after `INDEX_RETRY_AFTER_MS` (10 min)**, not on every tick;
   the queues run unhinted in between.

## Rebase onto 0.7.x (13/10)

The branch was rebuilt on `origin/main` (0.7.1 plus #114), commit by commit. The pre-rebase head
is kept as `backup/admin-balance-antes-0.7`.

- **Conflicts**, all resolved by union as `CUSTOMIZATION_MAP.md` prescribes:
  - `schema/balance.ts` and `types/balance.ts`: the 0.8.8 reservation fields plus `adminOps`;
  - `types/admin.ts`: the upstream `permission.insights_*` actions plus `balance.adjusted`;
  - `api/server/index.js`: the upstream imports plus `startAdminBalanceSweep`.
- **The reservation rule**, which the map required on this merge, is now implemented: see T1a and
  "Reservations".
- **The sweeper's `syncIndexes`** moved into `buildIndexWithRetry`.
- **Dropped and redone:** the 0.6.17 bump is replaced by 0.7.2, and the graphify commits are
  replaced by one regeneration at the end.
- The fork's new files came across unchanged; every mount point keeps the upstream lines.

## Review round 10

1. **`pendingLastError` holds the real error**, collected along the convergence.
2. **Marker receipts are conditional:** only when this call wrote the marker or a re-read
   confirms `pending`. When T2 lost to another finalization and the re-read failed, the answer is
   `OUTCOME_UNKNOWN`.
3. and 4. **Index name `stuckSince_exists_1`.** `syncIndexes` drops the round-8 `stuckSince_1`,
   and `stuckSince: null` values are unset once, before the indexes.
5. **The manual procedure goes through `planManualDecision`** and the operator script.
6. **The sweeper tries T2 once per item.**
7. **`describeError`** drops key values on any `E11000`/`dup key` message.

## Review round 9

1. and 2. **One marker rule** (above). Removed: the per-path fallbacks; the manual receipt
   construction now lives in `operationFromMarker`.
3. **Short waits between the three T2 attempts** (50 ms, then 200 ms), with `sleep` injectable.
4. **"is stuck" is logged once,** on the transition, after `stuckSince` was stored.
5. **`<queue>LastError`:** code plus a 200-character message, no duplicate-key values, unset on
   success.
6. **`stuckSince` index:** partial on `$exists`, and the field is unset (not nulled) when the
   operation settles.
7. **The stuck reason** uses `MAX_DECISION_ROUNDS`.
8. **I2 restated,** and the manual closing procedure added.

## Review round 8

1. **T1t removed.** After `PENDING_ALERT_TICKS` failed sweeps the sweeper only alerts:
   `stuckSince`, the error log, and `<queue>LastError`.
2. **T2 failing after this call's own decision** is retried up to 3 times, then answered from the
   marker. The sweeper finalizes later.
3. **DocumentDB.** The domain filters use an `$or` of single-type `$type` clauses and a `$nor` for
   arrays: no `$type` list, no `$not` around `$type`. A fork-only test keeps this file to those
   forms.

   **Verification:** the ban was **not** added to the upstream guard `documentdb.spec.ts`.
   Upstream itself uses `$not: { $type: 'array' }` (`message.ts`) in the commit that restored
   DocumentDB compatibility against a live cluster (#15375). That contradicts the premise for
   `$not`, and there is no evidence either way for a `$type` list. Putting an unverified rule in a
   guard whose verdicts are all live-verified would fail upstream code. This file simply uses the
   conservative forms.
4. **Cleanup:** the terminal condition and the stale `converge` JSDoc are gone, and the stuck log
   carries the real count.

## (e) Tests: invariant → test

All in `packages/data-schemas/src/methods/adminBalanceOperation.spec.ts` (61 tests, standalone
MongoMemoryServer) unless noted, plus `documentdb.spec.ts` (no pipeline updates anywhere).
68 tests after round 7.

| Invariant | Tests |
|---|---|
| I1 | "two requests that both read no marker decide once" (barrier); "a POST and the sweeper behind a barrier decide once"; lost acknowledgement; ten simultaneous requests; the 200-round race against `updateBalance`; "markers are never removed" |
| T1 compare-and-set | "the write built from a read matches that balance", a matrix of 14 values × 6 deltas, with `decisionFor` giving exactly one decision; "misses once the balance moved, the marker exists or the cap is full"; **ABA**: a stale request whose observed balance came back does not apply twice |
| domain | null, NaN on a credit and a debit, `2^53` with Δ=+1, `−2^53` with Δ=−1: all `BALANCE_INVALID` and untouched |
| I2 | sweeper decides after a crash post-insert, even with balance off; a pending operation is not gated; gate refusals write nothing; a lost finalization with a failed re-read gives `OUTCOME_UNKNOWN`, then the sweeper converges; **50 poisoned items back off and the 51st converges**; exponential backoff |
| I3 | a failed audit write is retried once; a lost flag-clear acknowledgement is not written twice; **two concurrent sweepers write exactly one entry** (three, in fact); three finalizers give one entry |
| I4 | a failed ledger write is still a final receipt, and the sweeper writes one row; a lost flag-clear acknowledgement completes through E11000; no row for a rejection |
| I5 | deleted after the decision gives `void`, not rejected, and no ledger; **a recreated balance gets a new `_id`**; a debit above the balance; a debit to exactly zero |
| I6 | the cap is the code constant whatever the environment says; at `MARKER_CAP`: `MARKER_LIMIT` and no growth; **two processes racing for the last slot** (barrier, 999 markers prefilled): one applied, one `MARKER_LIMIT`, receipts match the balance |
| 0.7.x rebase | reserved credits are not available for a debit, and a credit ignores them; a reservation taken between read and write turns the debit into a rejection (fails if the reservation clause is dropped); a reservation released in between makes the debit re-read, then it applies (two writes, since the apply pins the exact reservation state); for Δ ∈ {−40, −70, −100, +10} and `rc` ∈ {missing, 0, 30, 60, 1000} plus out-of-domain {null, '5', decimal, array, NaN, ±Infinity}, the write built from a read matches that balance and decides as `tc − rc` says, or `BALANCE_INVALID` on a debit; the 0.8.8 DocumentDB guard (index builds through the retry helper) passes |
| 0.7.x merge review | each out-of-domain `rc` (null, decimal, array, NaN, ±Infinity): one write, `BALANCE_INVALID` marker, balance untouched, and a credit still applies; an expired reservation of 500 with `tc = 1000` and a debit of 800: applied, reserved 0, available 1000, `reservations` empty, while a live one still counts; receipt, marker and audit carry reserved 30 / available 70; a busy index build (code 276, 20 ms deadline): `init` called, error logged, the pending item converges; under `TENANT_ISOLATION_STRICT` the manual procedure plans, then writes `manual:<operator>`, and the sweeper applies it |
| last round before the merge | the manual close with 500 expired and 1000 credits plans a debit of 800 as applied (reserved 0, available 1000) without touching the balance, then `--apply` prunes, writes and the sweeper applies (`tc` 200); `rc` negative is `BALANCE_INVALID`; every out-of-domain `rc` keeps `before/after: 100` and `reserved: null`; the reservation-class write pins `tc` and misses once it moves; reservations repaired between read and write: the `BALANCE_INVALID` write misses and the re-read applies; the manual close returns `pendingLastError` and `pendingFailures`; an injected clock one hour ahead does not release a live reservation; after a failed build, no `syncIndexes` until `INDEX_RETRY_AFTER_MS` has passed, the queue still converges unhinted, and the build is tried again after it |
| round 10 | the sweeper tries T2 once (no waits) and stores `10107 not primary` as `pendingLastError`; another call's marker, a T3 by another call and a failed re-read gives `OUTCOME_UNKNOWN` (fails if the marker receipt is unconditional); this call's own marker still answers from the marker; with the legacy `stuckSince_1` index and a `stuckSince: null` document, one sweep leaves `stuckSince_exists_1` only and unsets the null; `planManualDecision` writes once (then misses on `$ne`), the sweeper finalizes, a decimal balance plans `BALANCE_INVALID` with null numbers; `E11000`/`dup key` messages lose their values whatever the code |
| round 9 | a lost write acknowledgement with T2 failing is answered from the marker; a client retry while T2 still fails gets the same receipt (state, numbers, `decidedAt`, `ledgerRecorded:false`), never `OUTCOME_UNKNOWN`; T2 waits are exactly `[50, 200]`; "is stuck" logged once over three failing sweeps, and not at all when `stuckSince` cannot be stored; `LastError` keeps code and message without key values, truncates to 200, and is unset on success; the `stuckSince` index is partial on `$exists`. Mutation: replacing the marker receipt with an error fails 3 tests |
| round 8 | 20 failed sweeps under contention: `pending`, `stuckSince` set, `pendingLastError` recorded, no marker, error log with the id and real count; when the contention passes, the next sweep applies it and clears `stuckSince`. T2 down three times after this call's own decision: `applied` with `ledgerRecorded:false` answered from the marker, database still `pending`, no ledger row; then the sweeper finalizes with one row. Fork-only shape test: no `$type` list and no `$not` around `$type` in this file |
| round 7 | chat debits between read and write in rounds 0 and 1, round 2 applies: `applied`, `replayed:false`, not `OUTCOME_UNKNOWN` (fails on the old loop); `NumberDecimal('500')` and `[500]`: `BALANCE_INVALID` at once with a marker, value untouched; the compare-and-set matrix reads the observed value back through `lean()` and covers decimal, array, long and int32; an unmatched `$unset` keeps the entry; a failing prune keeps the new replay; the key just written is never pruned |
| round 6 | indexes dropped: the first tick recreates them and runs hinted; indexes dropped and `createIndexes` refused: unhinted fallback with `warn`, item converges; a failing ledger selection and a failing audit age query: the audit item is still processed; `requestedBy.id` missing: `INVALID_REQUEST` `requestedBy.id`, nothing written; **two identical concurrent retries behind a barrier: one entry, count 2**; 20 actors then actor-1 again then actor-21: actor-1 (most recent) kept, actor-2 cut |
| round 5 | `SERVICE_UNAVAILABLE` on gate, user and balance-count failures (nothing written), `OUTCOME_UNKNOWN` on a lost insert acknowledgement; per-queue fields (a failing ledger does not delay the audit); backoff from the failure time (injected clock); age from `*DueSince`, with `explain` showing `IXSCAN` and no `SORT` for all six queries; replay aggregation; void audited `unknown`; another action's key does not suppress |
| I7 | three finalizers: one winner, one row, one entry |
| tenant | the decision write is scoped; a swept operation runs in its own tenant (balance read and ledger row) |

**Mandatory mutations** (applied by script, then reverted). Each one fails the suite:

| Mutation | Tests that fail |
|---|---|
| drop `'adminOps.id': {$ne}` | ABA, and "misses once … the marker exists" (the compare-and-set alone already stops a second application when the balance moved) |
| clear `auditDue` before the audit write | "an audit write that fails is retried by the sweeper, once" |
| treat the ledger E11000 as an error | "a row written but whose flag clear was lost is completed through E11000" |
| drop the audit key check (extra) | "not written twice", "two concurrent sweepers write exactly one entry" |
| drop the reservation room clause | "a reservation taken between read and write turns the debit into a rejection" |
| skip the prune of expired reservations | "an expired reservation is pruned before a debit decision, then the debit applies" |
| drop `$nor:[R]` from the reservation-class write | "reservations repaired between read and write" |
| allow a negative `rc` | the three debit rows of the reservation matrix and "reservedCredits negative" |
| skip the prune in the manual close | "the manual close prunes expired reservations like the automatic convergence" |
| release with an unguarded `$inc` (before the follow-up of #111) | "pruning never leaves reservedCredits negative" and "reservedCredits out of sync with the reservations" |
| drop the reservation snapshot from the applied-debit write | "a chat prune and admission between the read and the apply write" (applies: `tc` 800 for 900 held) |
| drop the `rc < amount` condition of the compare-and-set | "the clamp is a compare-and-set: an admission that raised the counter is kept" |
| judge expiry by the injectable `clock()` | "an injected clock running ahead does not release a live reservation" |
| drop the index retry wait | "does not wait again until `INDEX_RETRY_AFTER_MS` has passed" |
| `before: null` for unreadable reservations | the seven out-of-domain `rc` tests and the reservation-class pin |

Route and handler:

- `packages/api/src/admin/balanceAdjustments.spec.ts` covers status per code, `Retry-After` on
  every 503 (`OUTCOME_UNKNOWN` and `SERVICE_UNAVAILABLE`), `OPERATION_VOID`, `MARKER_LIMIT`,
  `ledgerRecorded:false` as 201, and the gate before insertion.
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
   same body with the same id. A new id is a new adjustment. **After any 503, network error or
   timeout, never generate another id**: the first request may already have recorded, or even
   applied, the operation, and only the same id finds it.
2. Read the answer:

   | Status | Meaning | What to do |
   |---|---|---|
   | `201` | applied now | done |
   | `200` + `replayed:true` | applied earlier (a repeat) | done |
   | `201`/`200` with `ledgerRecorded:false` | applied; the ledger row is still being written | done, it is a success; the server finishes the row |
   | `422 INSUFFICIENT_BALANCE` | rejected for good; the balance did not move. The body carries `tokenCredits`, `reservedCredits` and `available` as decided | do not retry this id |
   | `409 BALANCE_INVALID` / `MARKER_LIMIT` | rejected for good. A `BALANCE_INVALID` with `field: 'reservedCredits'` (and `tokenCredits`) was caused by the reservations, not the balance | do not retry; `MARKER_LIMIT` means calling support |
   | `409 OPERATION_VOID` | the balance was deleted; the outcome is unknown and moot | do not retry |
   | `409 OPERATION_CONFLICT` | this id was used with another user, delta or reason | fix the client: generate a new id for a new adjustment |
   | `409 BALANCE_DISABLED` / `BALANCE_NOT_INITIALIZED` / `MULTIPLE_BALANCES`, `400 DELTA_ABOVE_CEILING`, `404 USER_NOT_FOUND`, `400 INVALID_REQUEST` (+ `field`) | refused before anything was written | fix the cause; the same id can be used again |
   | `503 OUTCOME_UNKNOWN` + `Retry-After` | recorded (or maybe recorded) but not decided yet | wait `Retry-After` seconds, repeat the **same** request |
   | `503 SERVICE_UNAVAILABLE` + `Retry-After` | this request recorded nothing (a dependency failed); an earlier one may have | wait, repeat with the **same** `operationId`, never a new one |
   | network error, timeout, other 5xx | unknown | repeat the **same** request |

3. **Every final answer is final on replay**: a rejected or void operation answers the same status
   every time, and an applied one answers `200` with `replayed:true`.
4. `GET /api/admin/balance-adjustments/:operationId` (`READ_BALANCES`) returns the receipt. It
   never writes. A `pending` operation converges by repeating the POST, or on its own through the
   sweeper.
5. `GET /api/admin/balance-adjustments/capabilities` returns `{version, balanceEnabled,
   maxDeltaCredits}` and is the support probe.
6. `GET /api/admin/balance-adjustments?decidedSince=<ISO date>&limit=<1..500, default 100>`
   (`READ_BALANCES`) lists the **caller's own** applied operations in its tenant, oldest decision
   first: `{operations: [receipt…], limit}`. It is the source a client reconciles its audit
   trail against when its own audit write failed after a confirmed credit (#294). To page, repeat
   with `decidedSince` set to the last `decidedAt` read (inclusive) and dedupe by `operationId`.
   An image without it answers `404` (no `GET /` route).

Receipt: `{operationId, state, user{id,email}, deltaCredits, reason, requestedBy, onBehalfOf,
replays[{requestedBy, onBehalfOf, at, lastAt, count}], balanceBefore, balanceAfter, balanceReserved, balanceAvailable, transactionId (applied only), ledgerRecorded, rejectCode,
voidReason, createdAt, decidedAt}`, plus `replayed` on the POST.

Deployment settings: `BALANCE_ADJUST_MAX_CREDITS` (default 100,000,000) and
`BALANCE_ADJUST_SWEEP_INTERVAL_MS` (default 60000; 0 disables the sweeper). The marker cap is
**not** a setting: it is the code constant `MARKER_CAP`.

### Scheduled audit reconcile (fork, fatia 2a)

`POST /api/admin/balance-audit/reconcile` (#163) rebuilds, for the **caller's own** applied
operations, the `balance.adjusted` entry the chain is missing. `startBalanceAuditSchedule`
(`packages/api/src/admin/balanceAuditSchedule.ts`) runs the same `reconcileBalanceAuditEntries`
on a schedule, in the API process of each tenant box, so it reaches that box's Mongo and needs no
credential:

- `listAdminBalanceAuditRequesters` returns everyone who requested an applied operation in the
  window, with how many of theirs are still `auditDue`; the pass calls the one-shot once per
  requester, with the clock frozen at the pass's start so they all share one window.
- `auditDue` operations are left to the outbox, exactly as the endpoint does; they are only
  counted (`pulados`). Failed operations and requester reads are counted (`erros`); later
  operations and requesters still run.
- Only the leader runs a pass; `protect` keeps a slow pass from overlapping the next. A run missed
  while the server was down is not replayed: the window (48 h for a daily run) covers it.
- Each pass logs one summary line, `[balanceAuditSchedule] run done` (error level `run done with errors`
  when `erros > 0`), with `decidedSince`, `decidedUntil`, `requesters`, `verificados`,
  `reconstruidos`, `ignorados`, `pulados`, `erros` — counts only, no personal data. The one-shot
  still logs its own `[balanceAudit] reconcile done` per requester (opaque id and counts), and a
  failing requester logs `requester reconcile failed` with its opaque id.

Settings, in `librechat.yaml`, read once at boot from the base config:

```yaml
balance:
  auditReconcile:
    enabled: false            # default; nothing is scheduled unless true
    schedule: '0 4 * * *'     # cron in `timezone`'s wall clock: 04:00 local, not UTC
    timezone: America/Sao_Paulo
    windowHours: 48           # at least twice the schedule's interval
```

The loader validates the file but keeps the raw object, so the defaults never reach `appConfig`;
the scheduler parses the block with the same schema, strictly. A wrong type or range (say
`windowHours: 0`) fails the whole file at load, like any other key. What only the job can judge —
a cron or timezone croner refuses, a cron with fewer than two upcoming runs, a misspelt key the
YAML schema would silently drop — logs `Not scheduled` and leaves the server up with the job off.
An empty `schedule` or `timezone` is a range error (croner would read `''` as the host clock).
A `windowHours` below twice the widest gap between upcoming runs logs
`windowHours does not cover one missed run` at boot (the job still runs). In a database shared
by several tenants the pass runs as system and covers all of them, like the sweeper; each
entry is still written in its operation's tenant. Admin config overrides and YAML reloads do not
reach the job: it reads the base config once, at boot. Every pass reaches back `windowHours` plus
15 minutes of slack (`WINDOW_SLACK_MS`), so the seam left by a pass starting a little after its
occurrence is covered; rereading is harmless, the reconcile is idempotent. Failed audit lookups
or writes are isolated per operation: the one-shot counts them in `erros`,
logs opaque operation/requester ids with bounded error metadata, and continues through the page
and later pages. A later run retries failed operations; successful writes retain their idempotency
keys. Ledger listing failures still abort that requester and are counted by the scheduler.
`getBalanceConfig` drops `auditReconcile`, so it never reaches the startup config clients read.

If the audit store fails for every one of N operations but ledger listing succeeds, the endpoint
still responds HTTP 200 with `erros: N` and zero verified/reconstructed entries. Consumers must
inspect the counts rather than treating HTTP 200 as proof that the audit trail is complete.
If the ledger itself cannot be listed, the endpoint responds HTTP 500; the scheduled job counts
that requester failure and continues with other requesters.
