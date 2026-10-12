# Admin balance operations: design

Status: proposal for review (PR #111, after the 4th `/code-review` round). No code follows this
document until the three-model review closes it.

Scope: `POST /api/admin/balance-adjustments` and the data layer behind it
(`packages/data-schemas/src/methods/adminBalanceOperation.ts`). Goal: credit or debit a user's
balance **exactly once** per `operationId`, with a receipt that never lies, a ledger row that
follows the balance, and an audit trail.

## 0. Constraints that shape everything

- **No multi-document transactions.** Production Mongo is standalone:
  `labschat-ansible/ansible/roles/labschat/templates/docker-compose.yml.j2:81` runs
  `mongod --auth` without `--replSet`. A transaction across the balance and the operation document
  is not available. Turning on a one-node replica set needs a keyFile, `rs.initiate()`, a URI change
  and a maintenance window on five hosts (plan `2026-10-12-fork-ajuste-saldo`, decision of 12/10).
  It stays out of scope. Everything below uses **single-document atomic updates only**.
- **Several processes may run the same code against the same database.** fiepi runs two apps on one
  Mongo. There is no leader: `packages/api/src/cluster/LeaderElection.ts` needs Redis, which not
  every tenant has. Every step must therefore be safe when two processes run it at the same time.
- **The credit and the decision must move together.** `tokenCredits` lives on the balance document.
  So the decision record that stops a second application must live on that **same document** and
  change in the **same update**. That is the marker; nothing else can play that role.

## (a) State model

### Documents

**Operation** (`adminbalanceoperations`, `_id = operationId`). This is the source of truth for the
lifecycle and the receipt.

```
state:        pending | applied | rejected | void
rejectCode:   INSUFFICIENT_BALANCE | BALANCE_INVALID | MARKER_LIMIT      (rejected only)
voidReason:   BALANCE_DELETED                                            (void only)
balanceId, user, deltaCredits, reason, requestHash, requestedBy, onBehalfOf, replays[]
transactionId          (pre-generated ObjectId; the ledger row's _id)
balanceBefore/After    (copied from the marker; null when non-finite)
decidedAt, finalizedAt
ledgerDue: boolean     (outbox flag: applied and ledger row not yet confirmed)
auditDue:  boolean     (outbox flag: decision audit entry not yet confirmed)
```

**Marker**, an entry in `balance.adminOps` (`select:false`). It is the **lock and the proof of
decision**. Its full form is `{id, nonce, kind, code, delta, before, after, tx, at}`; after
finalization it is compacted to `{id}`. Markers are **never removed** (see I1 and I6).

### States and transitions

```
               T1a decide-apply ──► (marker kind=applied) ──┐
 (none) ──T0──► pending                                     ├─T2──► applied ──T4──► (ledgerDue=false)
               T1b decide-reject ─► (marker kind=rejected) ─┘   └─► rejected
               T1c cap full ─────────────────────────────────────► rejected (MARKER_LIMIT)
               T3  balance document gone ────────────────────────► void (BALANCE_DELETED)
 applied | rejected | void ──T5──► (auditDue=false)
```

`applied`, `rejected` and `void` are final. No transition leaves a final state. T4 and T5 only clear
outbox flags; they never change `state`.

| # | Transition | Mongo write | Atomicity condition (the filter) |
|---|---|---|---|
| G | gate (new operation only) | none; reads balance switch, ceiling, user, balance count | not persisted, so it can be refused and retried freely |
| T0 | create | `Operation.insertOne({_id: opId, state:'pending', ledgerDue:false, auditDue:false, …})` | unique `_id`; on E11000 the request joins the existing operation |
| T1a | decide, apply | `Balance.updateOne(F_apply, [{$set:{tokenCredits: tc+Δ, adminOps: concat(adminOps,[marker(applied)])}}])` | `F_apply = {_id: balanceId, 'adminOps.id': {$ne: opId}, 'adminOps.<CAP-1>': {$exists:false}, tokenCredits: {$type:'number', $gte: Δ<0 ? -Δ : -MAX, $lte: MAX}}` |
| T1b | decide, reject | the same pipeline with `marker(rejected, code = finite ? INSUFFICIENT_BALANCE : BALANCE_INVALID)` and no credit move | `F_reject = {_id, 'adminOps.id': {$ne}, 'adminOps.<CAP-1>': {$exists:false}, $or:[non-number, $nor:[finite], (Δ<0 ? tc < -Δ)]}`, the exact complement of `F_apply` among non-full documents |
| T1c | cap full | `Operation.findOneAndUpdate({_id, state:'pending'}, {$set:{state:'rejected', rejectCode:'MARKER_LIMIT', auditDue:true, …}})` | allowed only after a read shows the document exists, has no marker for `opId`, and has `CAP` markers. Markers are never removed, so a full array stays full and no decision can ever land |
| T2 | finalize | `Operation.findOneAndUpdate({_id, state:'pending'}, {$set:{state: marker.kind, rejectCode, balanceBefore/After, decidedAt: marker.at, finalizedAt: now, ledgerDue: kind==='applied', auditDue: true}})`, then `Balance.updateOne({_id: balanceId, 'adminOps.id': opId}, {$set:{'adminOps.$': {id: opId}}})` (compaction) | `state:'pending'`: exactly one finalizer wins. Compaction keeps `id`, so `$ne` still blocks |
| T3 | void | `Operation.findOneAndUpdate({_id, state:'pending'}, {$set:{state:'void', voidReason:'BALANCE_DELETED', finalizedAt, auditDue:true}})` | allowed only after a read returns **no balance document** with `_id = balanceId`. Balance `_id`s are never reused, so no decision can ever land |
| T4 | ledger | `Transaction.insertOne({_id: transactionId, tokenType:'credits', context:'admin-adjustment', rawAmount:Δ, rate:1, tokenValue:Δ})` (E11000 = done), then `Operation.updateOne({_id, ledgerDue:true}, {$set:{ledgerDue:false}})` | unique `_id` on the row, conditional flag clear |
| T5 | audit | `AuditLog` entry with `metadata.idempotencyKey = '<opId>:decided'`, written only if no entry with that key exists, then `Operation.updateOne({_id, auditDue:true}, {$set:{auditDue:false}})` | key pre-check plus conditional flag clear (at least once; see I3) |

**Who runs what.**

- **The POST** runs G, then T0, T1, T2, T4 and T5 for **its own** operation only. T4 and T5 are
  best effort inline: a failure leaves the flag set and does not change the answer.
- **The sweeper** runs the same convergence for every `pending` operation older than 30 s (T1, T2
  or T3), then T4 for every operation with `ledgerDue`, then T5 for every operation with
  `auditDue`.
- **There is no housekeeping in the request path.**

**Sweeper.** It is a periodic job started at boot next to `startExpiredFileSweep`
(`api/server/index.js:235`): one tick at boot, then every 60 s, at most 50 operations per task
per tick. It queries in system context and runs each operation inside
`tenantStorage.run({tenantId: op.tenantId})` so the tenant plugin scopes every write. It needs no
leader, because every write above is conditional: two sweepers, or a sweeper and a POST, racing on
one operation produce the same final state.

**Convergence algorithm** (POST and sweeper, for one pending operation `op`):

1. Read the balance document `op.balanceId` with `+adminOps`.
2. If there is no document, run T3 (void).
3. If the document has a marker for `op._id`, run T2 with that marker.
4. If `adminOps.length >= CAP`, run T1c.
5. Otherwise run T1a, falling back to T1b. On a write error, re-read the marker; never repeat a
   write blindly. Then go back to step 3, at most 5 rounds, after which the result is
   `OUTCOME_UNKNOWN` and the operation stays pending for the sweeper.

## (b) Invariants

**I1. A delta is applied at most once, by structure.** A credit moves only inside T1a, whose filter
requires the marker `opId` to be absent. T1a writes that marker in the same single-document update.
Markers are never removed (compaction keeps `id`). Hence after the first T1a or T1b for `opId`,
no later T1 for `opId` can match, whatever the timing.

**I2. Every operation reaches a final state without the client.** From `pending`, the convergence
algorithm always ends in T2, T1c or T3, or leaves the operation pending for a later attempt. The
sweeper retries every pending operation older than 30 s on every tick. No step consults
deployment state (the gate runs only before T0), so no refusal can pin an operation in `pending`.
The flags `ledgerDue` and `auditDue` likewise converge to `false` through the sweeper.

**I3. Audit is at least once and deduplicable.** `auditDue:true` is set in the same write that
finalizes the operation (T2, T1c, T3). It is cleared only **after** the entry is written. A crash
before the write leaves the flag set, so the entry is retried: no loss. A crash or lost
acknowledgement after the write leaves the flag set too, and the key pre-check skips the second
write. If two writers race past the pre-check, both entries carry the same
`metadata.idempotencyKey`, so readers dedupe by that key. A unique index is not possible here: the
audit log is hash-chained and its writer retries every E11000 as a sequence conflict.

**I4. The ledger follows the balance.** A ledger row exists for `opId` if and only if the
operation is `applied`, with at most one row (unique `_id = transactionId`). The row is written
only for `state:'applied'`, which comes only from an applied marker, which exists only if the
credit moved (I1). `ledgerDue` stays `true` until the row is confirmed, and the sweeper retries it
(I2). There is no "give up" state and no attempt counter.

**I5. The receipt never says "nothing changed" when something changed.**

- `rejected` is written only from a rejected marker, which is the balance document's own record
  that the credit did not move in that update (T1b), or from T1c, where no decision can ever land.
- `void` says "outcome unknown: the balance this operation targeted was deleted". It never says
  nothing changed.
- A gate refusal persists nothing and answers before any write.
- `balanceBefore`/`balanceAfter` come only from the marker. They are `null`, never invented, when
  the value is not finite.

**I6. The marker array is bounded.** `F_apply` and `F_reject` require `'adminOps.<CAP-1>'` to be
absent, so no write can push the array past `CAP` entries (proposed `CAP = 1000`). Compacted
entries are about 50 bytes, so a full array is about 50 KB, well inside the 16 MB document limit.
`CAP` manual adjustments for a single user is far beyond expected use. Hitting it is a visible,
final `MARKER_LIMIT` rejection plus a runbook item (archive the array with the route quiesced),
never silent eviction.

**I7. One finalizer.** Every transition out of `pending` is filtered on `state:'pending'`, so
exactly one wins. The losers re-read and answer from the winner's result.

## (c) The eight findings

| # | Sequence that breaks an invariant | Design fix |
|---|---|---|
| 1 | A pending operation with no marker (crash after T0) is retried after the deployment turned balance off. The gate answers 409 on every retry. The operation stays `pending` forever and the client loops on 4xx. Breaks I2. | **The gate runs only before T0.** Inserting the operation is the commitment, and from then on only the balance document decides. The sweeper decides such operations without any client. This reverses round 3, item 6, and the reason is recorded here. |
| 2 | `auditRecorded` is claimed, then the process dies before the audit write: the flag says recorded and the entry is lost. Or the write lands, its acknowledgement is lost, the flag is released, and the retry writes a second entry. Breaks I3. | **Outbox flag cleared after the write** (`auditDue`), plus an idempotency key in the entry with a pre-check. Loss becomes impossible; a duplicate is rare and carries the same key. |
| 3 | T1a applies Δ to balance B. The user's balance is deleted and recreated (B′). Finalization finds B missing, finds a balance for the user, and records `BALANCE_REPLACED` ("nothing changed") although Δ was applied to B. Breaks I5. | **`void` with `BALANCE_DELETED`**: the outcome is unknown and stated as such. Drop `BALANCE_REPLACED`/`BALANCE_REMOVED` and the "marker on another balance" lookup: a decision only ever writes on `op.balanceId`. |
| 4 | Request A reads `pending`. B finalizes, and 24 h later the marker is pruned while A is still alive (long GC pause, stuck socket). A's T1 finds `$ne` open and applies again. Breaks I1. | **Markers are never removed**: compact on finalize and bound by `CAP` (I6). Protection stops depending on a clock. Alternative (B) is kept below in case `CAP` is rejected. |
| 5 | T1a lands, then T4 or T2 fails, and the client never retries. The operation stays `pending`: no ledger row, no final receipt. Breaks I2 and I4. | **T2 does not wait for the ledger**: the operation becomes `applied` with `ledgerDue:true`. The sweeper drives T4. Pending operations are converged by the sweeper, not by client retries. |
| 6 | `maintain()` runs before the response. A slow ledger retry for another operation delays or times out a POST whose own decision was already made. The client sees 503 and retries a decided operation. | **No housekeeping in the request.** All of it moves to the sweeper. The POST touches only its own operation. |
| 7 | A marker written on balance B′ (via the old "elsewhere" path) is never pruned, because pruning only looks at `op.balanceId`. Breaks I6. | Moot: markers are only written on `op.balanceId`, never pruned, and bounded by `CAP` per document. |
| 8 | `finalize` checks `op.ledgerRecorded` on a pending operation, which is never true there. It is dead code that suggests a state that does not exist. | **Removed.** Ledger state is the `ledgerDue` flag, set only by T2. |

### Alternatives considered

- **Mongo transaction** (balance and operation in one transaction). This is the simplest correct
  design, but standalone Mongo cannot run it (section 0). Revisit if the fleet ever moves to a
  replica set; the operation document and the outbox flags would stay, and the marker could go.
- **(A, proposed) Permanent marker with a count cap.** One extra filter clause and no clocks. The
  cost is a hard per-user limit (`CAP`) that needs a manual runbook when hit.
- **(B) Monotonic floor.** Each operation gets a per-balance `seq` from `$inc` on
  `balance.adminOpSeq`. A unique index `{balanceId, seq}` on operations lets a walker claim a gap
  with a void placeholder. The walker raises `balance.adminOpFloor` past contiguous final
  operations and pulls their markers in the same update, and `F_apply` adds
  `adminOpFloor < op.seq`. This is structural and needs no cap, but it adds a counter, a floor, a
  unique index, placeholders and a walker. Pick it only if `CAP` is unacceptable.
- **Operation collection as truth, marker only as a lock.** That is what (a) already is: state,
  receipt, ledger and audit come from the operation document, and the marker only proves the
  decision. It cannot shrink to a bare lock, because `before`/`after` must be captured inside the
  credit update.
- **Audit via upsert by key.** The hash-chained `AuditLog` is append-only: it blocks updates and
  bulk writes, and E11000 means a sequence race. A separate idempotent audit collection would
  duplicate the compliance trail. Rejected in favour of the key plus pre-check (I3).

## (d) What to remove

- marker pruning, `finalizedAt` retention, `MARKER_RETENTION_MS`, `PRUNE_BATCH`;
- `maintain()`, `MAINTENANCE_BATCH`, and every housekeeping call in the request path;
- `settleAttempts`, `settleAttemptNonces`, `MAX_SETTLE_ATTEMPTS`, `LedgerWriteError`,
  `countLedgerFailure`, the `Transaction.exists` check, and the "closed unrecorded" state;
- `retryLedger` as a request-path step, and the `balance.ledger_recorded` audit action (a ledger
  retry is not a decision);
- `resolveMissingBalance`, the "marker on another balance" lookup, `BALANCE_REPLACED` and
  `BALANCE_REMOVED`;
- the `auditRecorded` claim and release;
- the gate on existing operations (`gateFirstDecision` in `continueExisting`), `USER_NOT_FOUND` on
  replays, and `checkFirstDecision` for pending operations;
- the dead `op.ledgerRecorded` branch in `finalize`.

What stays:

- the operation document, the marker and its `$ne` guard;
- the per-request nonce for `replayed`;
- the e-mail-to-user comparison on replay;
- `replays[]`, the userId normalization, the gate before insert;
- NaN rejection as `BALANCE_INVALID`.

## (e) Deterministic test plan

The harness is MongoMemoryServer **standalone** (like production), with no sleeps for ordering.

- **Barrier.** A spy on `Balance.updateOne` holds pipeline updates until N callers arrive, then
  releases them together.
- **Fault points.** Named injection points throw or "lose the acknowledgement", which means the
  real write runs and then the call throws:
  - `afterInsert`;
  - `decisionWrite`;
  - `afterDecision`;
  - `finalizeWrite`;
  - `ledgerInsert`;
  - `ledgerFlagClear`;
  - `auditWrite`;
  - `auditFlagClear`.
- **Sweeper.** It is invoked as a plain function, `sweepOnce({now})`, with an injected clock. The
  periodic timer is tested apart.

| Invariant | Tests |
|---|---|
| I1 | two requests behind a barrier on one operation, with exactly one T1 match. The same with POST against sweeper, and with two sweepers. A decision attempted **after compaction** still does not match. Lost acknowledgement on `decisionWrite` resolves by re-read. A 200-round race against `updateBalance`, where the marker's after − before always equals Δ on applied. **Mutation**: dropping `$ne` must fail the barrier test |
| I2 | a fault at `afterInsert` with no retry: `sweepOnce` decides it. A fault at `afterDecision`: the sweeper finalizes. Balance switched off after T0: the sweeper still decides, and the POST answers from the operation. Balance document deleted: `void`. Every case asserts a final state after one `sweepOnce` |
| I3 | a fault at `auditWrite`: the entry is absent and `auditDue` is true, then the sweeper writes exactly one. A fault at `auditFlagClear` (write landed): the sweeper's pre-check finds the key and writes no second entry. Two sweepers behind a barrier on the audit write: at most two entries, same key. **Mutation**: clearing the flag before the write must fail the first test |
| I4 | a fault at `ledgerInsert`: the operation is `applied` with `ledgerDue`, then the sweeper inserts one row. A fault at `ledgerFlagClear`: E11000 on retry and still one row. No row ever for `rejected` or `void`. **Mutation**: treating E11000 as an error must fail |
| I5 | a property test over random interleavings of adjustments and consumption: for every final receipt, `applied` means the real balance moved by Δ inside the marker's update, and `rejected` means it did not. A balance deleted after T1a gives `void`, never `rejected`. NaN and Infinity give `BALANCE_INVALID` with `null` numbers |
| I6 | fill to `CAP`: the next operation is `MARKER_LIMIT`, and both filters refuse at `CAP` under a barrier (two operations racing for the last slot: one is decided, the other is `MARKER_LIMIT`). The array never exceeds `CAP` |
| I7 | three finalizers behind a barrier: one wins, and the others return its state. Exactly one `auditDue` cycle and one audit entry |

The route tests keep the HTTP contract: status per code, replay statuses, gate-before-insert
codes, `GET` read-only, and the capability gates.

## Contract changes for the route (to confirm in review)

1. **New final state `void`** (`voidReason: BALANCE_DELETED`), answered as `409 OPERATION_VOID`
   on the first response and on replays. It replaces `BALANCE_REPLACED`/`BALANCE_REMOVED`.
2. **New final rejection `MARKER_LIMIT`** (409).
3. **The gate applies only to new operations.** An existing `operationId`, pending or not, answers
   from the operation and never returns `BALANCE_DISABLED`, `DELTA_ABOVE_CEILING` or
   `USER_NOT_FOUND`. This reverses round 3, item 6.
4. **`201`/`200` can carry `ledgerRecorded:false`** while the sweeper is still writing the row.
   The receipt is final as soon as the decision is.
5. **The receipt drops the internal attempt fields**; it never had them in the contract.
