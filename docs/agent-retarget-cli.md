# Agent model retarget (`config/retarget-agents.js`)

Moves an **explicit, operator-supplied list** of agents from one provider/model to another
through the app's own agents API. It never touches MongoDB directly: every write is the same
`PATCH /api/agents/:id` an editor's save sends, so the ACL middleware, the update validation
and the agent's version history apply unchanged. The PATCH body is always exactly
`{ provider, model, expected }`, where `expected` is the precondition described below.

Code: `packages/api/src/agents/retarget/` (engine, preconditions, HTTP gateway, session, trail,
CLI). `config/retarget-agents.js` only supplies the Chromium launcher.

## Concurrent edits: every write is conditional

Every PATCH carries `expected` (`updatedAt`, version count, provider and model of the
observation the write was decided on). The server applies it atomically only if the agent
still has that revision (docs/agent-update-precondition.md), and answers
`X-Agent-Precondition: applied` when it did. So:

- **Prevented:** overwriting a save an owner made after the tool's read. The PATCH is refused
  with `409`; the agent ends `failed` with `write_rejected:precondition_failed` and, when it
  changed, `manual_review_version_history`. That refused PATCH wrote nothing. When it was the
  retry after a 429, the record also carries `write_unconfirmed` and the next `apply`
  reconciles it like an interrupted write.
- **Prevented:** a write that reaches the server late (a timed-out request still running, a
  proxy retry). It carries the revision it was decided on, so it is refused once anything
  (a later run, a rollback, an editor) has written since, on a server with the precondition.
  The tool retries within a run only after a `429`, which the server refused before any
  handler saw it, and only once: a second `429` is `write_rejected:http_429` (nothing
  written, not `write_unconfirmed`), and so is the retry refused on a server without the
  precondition (`retry_refused:precondition_unsupported`, which also stops the run). The
  automatic restore and an explicit `rollback` follow the same rule: one retry after a `429`,
  only when the re-read shows the agent at the same revision and announces the precondition
  (a second `429`, a changed or unreadable agent ends `rollback_rejected:http_429`; a re-read
  without the precondition ends `rollback_refused:precondition_unsupported` and stops the run).
  After any other lost answer it does not retry: an unchanged re-read does not
  prove the PATCH will not land, since it may still be in flight towards a handler without the
  precondition, where a retry would be a second unprotected write.
- **Prevented by construction:** loss of any field other than `provider`/`model`. The tool never
  sends `model_parameters`, and agents that store the model in `model_parameters.model` are
  blocked for a manual edit (`parameter_model_stored`). A conditional PATCH that does not name
  `tools` keeps the stored tools: the MCP permission gate, which on an ordinary save strips the
  MCP tools of an agent whose author may no longer use MCP, does not run for it.
- **Current behavior, pending a product decision:** that rule is not specific to this tool. Any
  client that sends `expected` without `tools` keeps an agent's stored MCP tools, even when its
  author has lost the MCP permission and an unconditional save would strip them. Running them
  is still checked against the user of each chat request, so nothing new runs; whether such a
  save should keep or drop the stored tools is for the product owner to decide.
- **Fail closed on an older server, before every PATCH:** each write (the migration, its retry,
  the automatic restore and `rollback`) is decided on a read of the agent
  (`GET /api/agents/:id/expanded`) made right before it, and is sent only when that read
  answered `X-Agent-Precondition: supported`. The check is per write, not per run: a stack
  whose pool is swapped mid-run to an image without the precondition (a mixed pool, an image
  rolled back in the window) is found on the next agent's read. It never probes with a PATCH:
  a server without the precondition ignores `expected` and can still write on an update with
  no fields (its MCP gate rewrites `tools`). Without the header nothing is sent and the run
  stops whatever `--max-failures` says: `apply` ends the agent `failed` with
  `probe_failed:precondition_unsupported` (`retry_refused:precondition_unsupported` for a
  retry, `rollback_refused:precondition_unsupported` for an automatic restore) and every later
  agent `not_attempted`; `rollback` ends `blocked` with
  `probe_failed:precondition_unsupported`, leaving the migration as its source. Deploy the
  precondition to the stack before its window.
- **Fail closed if a write still comes back without the header** (a proxy dropping it, a
  server replaced between the read and the PATCH): the agent ends `failed` with
  `precondition_not_applied` and `write_unconfirmed` (the write landed on an unchecked
  revision; `rollback` accepts its intent), or `rollback_incomplete` with
  `precondition_not_applied` for an automatic restore, and the run stops whatever
  `--max-failures` says, also when the re-read fails.
- **Only a confirmed response counts:** a write is protected only when its PATCH response says
  `X-Agent-Precondition: applied`. A write whose response never arrived (a timeout, a reset
  after the request was sent, a 5xx) is `write_unconfirmed` even when the re-read finds the
  agent on the target (`unconfirmed_write:<code>`, `uncertain_write:<code>`,
  `unverified_write:<code>`), and the run stops, without a retry, whatever `--max-failures`
  says: the client cannot tell whether a handler with the precondition took it. An automatic
  restore without its response ends `rollback_incomplete` with `rollback_unconfirmed:<code>`
  and `write_unconfirmed`, and also stops the run; a restore refused with `429` ends
  `rollback_incomplete` with `rollback_rejected:http_429` instead (nothing written, no
  `write_unconfirmed`). The next `apply` reconciles the agent first (`reconciled_intent` when
  nothing but the tool's write landed, `unresolved_intent` for a review otherwise). The
  residue is therefore at most one write per run without a confirmed precondition, always
  reported: the one between a read and the PATCH that follows it, or the one whose response
  was lost.
- **Between runs, wait out the PATCH that may still be in flight.** A later `apply` that reads
  the agent unchanged writes it again, and the record of that write (landed or unconfirmed) is
  marked `rewrote_over_unconfirmed`; a run whose own write was refused writes nothing and keeps
  the earlier write pending (`earlier_write_unconfirmed`):
  on a server with the precondition the late PATCH is then refused, but on a handler without
  it the late PATCH can still land afterwards and undo the new write (or an owner's edit made
  since). After a run stopped on `write_unconfirmed`, wait past the proxy's request timeout,
  run `verify`, and only then `apply` again; do not repeat `apply` while a PATCH may still be
  in flight.
- **`reconciled_intent` does not attest the precondition:** it is version arithmetic (the agent
  is on the target, exactly one version was added, every preserved facet matches the intent's
  observation), not a statement that the server checked `expected`. A late write that landed
  on a handler without the precondition and changed nothing else reconciles the same way;
  the trail keeps the earlier `write_unconfirmed` record that shows it was never confirmed.
- **Trust boundary:** the header is a statement by the app the tool talks to over HTTPS. The
  agent reads are served `Cache-Control: private, no-store`, so a cache does not replay the
  answer of another server version. An intermediary that forges response headers is outside
  this threat model: it could equally rewrite the bodies the tool reads.

What it does not do: stop an owner who saves _after_ the tool's write from changing the model
again. `verify` reports that (`not_on_target`, `edited_since_migration`); the trail and the
agent's version history show the order.

## Inputs and outputs (all local, never versioned)

The tool resolves every path through symlinks and refuses a list, trail, key or session file
inside any git working tree, a path that is itself a symlink, and (for the key and session
files) anything but a regular, owner-only (`0600`) file owned by the user running the tool.

List (`list.json`), one per stack and tenant:

```json
{
  "stack": "canary",
  "origin": "https://stack.example",
  "tenantId": null,
  "target": { "provider": "<endpoint name>", "model": "<target model>" },
  "agents": [{ "id": "agent_<id>", "from": { "provider": "<endpoint>", "model": "<model>" } }]
}
```

- `origin` is the only `--base-url` accepted for this list.
- `tenantId` must equal the tenant of the account the session authenticates as (`null` on a
  stack without tenants): agent ids are unique per tenant, not globally.
- Unknown keys, duplicate ids, more than 500 agents, and an entry whose `from` already equals
  the target are rejected.

Trail (`trail.jsonl`): one JSON line per agent and step, `0600`, fsynced per line. Each record
carries stack, origin, tenant, a digest-key id, agent id, outcome, reason codes, and before/after
observations: provider, model, `model_parameters.model`, version count, `updatedAt`, and
per-facet **counts and HMAC-SHA256 digests** (`tools`, `mcp`, `files`, `graph`, `parameters`,
`document`). No name, instructions, author, contact, file id or credential is written. A trail
line that does not match the schema refuses the whole file.

**Cut-short last line (`invalid_trail: torn_tail`).** Every record is one fsynced line, and an
intent is durable before its PATCH is sent: a record the file system takes only in part (a full
disk or quota returns a short count, not an error) fails with `trail_write_failed`, the PATCH it
announces is never sent, and the run refuses every later record. A last line without its
newline is therefore a record interrupted mid-write (crash, full disk), and the write it would
have announced was never sent:

- a cut-short **intent** (`"outcome":"writing"`): its PATCH was not sent;
- a cut-short **outcome**: the intent before it is complete, and is what the next `apply`
  reconciles, so dropping the fragment loses no evidence of a write.

Every mode refuses the trail until it is recovered, by hand and keeping the evidence:

1. Copy the trail as it is (`cp trail.jsonl trail.jsonl.torn-<date>`); keep the copy with the
   key, it is the evidence of what was cut.
2. Look at the fragment (`tail -c 300 trail.jsonl.torn-<date>`) and note its agent id and
   outcome. An intent fragment means that agent was not written; an outcome fragment means its
   previous `writing` line is now the last one for the agent.
3. Drop the unterminated last line, nothing else:
   `sed '$d' trail.jsonl.torn-<date> > trail.jsonl && chmod 600 trail.jsonl`. Check with
   `diff` that only that fragment is gone.
4. Run `plan`, then `apply`. A `writing` intent left without its outcome is reconciled
   against the agent first (`reconciled_intent`, or `unresolved_intent` for manual review).

A malformed line anywhere else is not a torn tail and is never repaired this way.

Digest key (`trail.jsonl.key`): 32 random bytes, `0600`, created on the first run. The digests
are keyed so that someone holding only the trail cannot confirm a guess ("does this agent use
tool X?") by hashing candidates. The trail is still sensitive metadata (counts, ids, models):
keep both files protected, and never share the key with the trail.

Keep the original key with its trail for the entire migration, including reconciliation and
review. Do not rotate or replace it while an intent is unresolved. If the key is missing and
the trail is nonempty, the CLI refuses to create a replacement: restore the original from a
protected backup. If a different key is used, an unsettled intent under the original key blocks
apply, verify, resolve and rollback for that agent; records under the replacement key cannot
settle it. Restore the original key and follow the reconciliation procedure below. If the key
cannot be recovered, preserve the trail and stop for a controlled manual investigation; do not
delete the pending intent or treat a new trail as evidence of a clean migration. Once every
intent is settled and reviews resolved, archive the trail and its key together in protected
storage and start a new trail with its own key for a new migration.
These checks require the original trail to remain intact: replacing or deleting both files is
indistinguishable from a new migration. Keep the trail and key in durable, access-controlled
storage and do not run concurrent commands against the same files.

## Session

The API bans clients whose User-Agent is not a browser, so requests run inside a real headless
Chromium context. Authentication comes from a Playwright storage-state file of an account that
logged in through the UI:

```sh
export RETARGET_STORAGE_STATE=/local/path/state.json   # 0600, never inside a checkout
```

Opening a session calls `POST /api/auth/refresh` (this writes to the server's session store,
also in `plan` and `verify`), keeps the access token in memory, checks the returned user's
tenant against the list, and **writes the rotated cookie back to the storage-state file**
atomically, so the next command still authenticates. After that, `plan` and `verify` sessions
refuse any non-GET request. Driver errors are replaced by fixed messages: Playwright's own can
include the request's Cookie header.

Run from a checkout with dependencies installed (`npm ci`, `npm run build:data-provider`,
`npm run build:data-schemas`, `npm run build:api`, `npx playwright install chromium`).

The account needs the agent CREATE permission (the PATCH route checks it) and EDIT on each
agent, or the agents-management capability bypass. `plan` reads through the EDIT-gated
`/expanded` route, so a missing EDIT shows up there; a missing CREATE only shows up on `apply`,
as `write_rejected:http_403` on the first PATCH, which writes nothing.

## Modes

```sh
node config/retarget-agents.js plan     --list L --trail T --base-url https://stack
node config/retarget-agents.js apply    --list L --trail T --base-url https://stack --confirm <stack> [--only id,id] [--max-failures 0]
node config/retarget-agents.js verify   --list L --trail T --base-url https://stack
node config/retarget-agents.js rollback --list L --trail T --base-url https://stack --confirm <stack> --agent <id>
node config/retarget-agents.js resolve  --list L --trail T --base-url https://stack --confirm <stack> --agent <id>
```

Exit codes: `0` every agent ended well; `1` refused before any agent was written (arguments,
scope, files, session, tenant); `2` at least one agent was blocked, failed, rolled back or not
attempted, the run stopped part way, or a write mode could not close its session. Only `1`
guarantees no agent was written. It does not mean nothing changed: by then the session may
have rotated its cookie (`POST /api/auth/refresh`, written back to the storage-state file) and
the first run created `<trail>.key`.

### `plan` (dry-run)

Reads the served catalog (`GET /api/models`) once, then each agent, and records `planned`,
`skipped` or `blocked` with reasons. This is the reviewed decision `apply` is bound to.

### `apply`

For each agent: reconcile any unconfirmed earlier write (the latest `writing` intent that no
later record settled: a later `not_attempted`, a `read_failed` before the agent was read, a
`probe_failed` or another unconfirmed failure leaves it pending; a later rollback or `resolve`
settles it), read (the read the write is decided on), re-check every precondition,
require the latest `plan` record to say `planned` for the list's `from` and `target`
(`plan_target_mismatch` otherwise) with the same version, revision and digests (`not_planned` /
`changed_since_plan` otherwise), require that read to announce the precondition
(`probe_failed:precondition_unsupported` otherwise, and the run stops), **record a `writing`
intent (fsynced)**, write once with the precondition, re-read and verify. A retry, and an
automatic restore, are sent only when the re-read they are decided on announces it too. The catalog is read before the first write; failing to read it aborts
with nothing written. After more than `--max-failures` failures (default `0`) the remaining
agents are recorded `not_attempted`.

Automatic rollback of an agent happens only when the version grew by exactly one (the tool's
write was the only one) and a postcondition still failed; it writes `{ provider, model }` back
and is `rolled_back` only if the model is restored, exactly one more version was recorded, the
parameter model is unchanged, and every preserved facet matches. Anything else is
`rollback_incomplete` with `manual_review_version_history`.

If a run is interrupted after a write was sent (crash, lost response, failed re-read), the
trail keeps the `writing` intent or a record marked `write_unconfirmed`. The next `apply`
settles it first: `migrated` with `reconciled_intent` when the postconditions hold against the
intent's observation, a new write when the agent reads unchanged, whose record is warned
`rewrote_over_unconfirmed` when it landed or may have (reading unchanged does not prove the earlier PATCH never lands: on
a server with the precondition a late attempt is refused by its stale revision; on one
without, it can still land, which is why the earlier run stopped, why `apply` should not be
repeated while it may be in flight, and why the stack must run the precondition before the
window), `failed` with
`unresolved_intent` otherwise. An intent recorded for another target is never reconciled
automatically (`intent_target_mismatch`). `rollback` also accepts a `writing` intent as its
source.

**A failure that asks for manual review stays pending.** When an agent's latest action in the
trail carries `manual_review_version_history` (a failed write, an unresolved intent, an
incomplete rollback), later `apply` runs record it `blocked` with `manual_review_pending`
instead of re-planning it; in particular, an agent that a concurrent editor moved to the target
is not turned into a `skipped` success. After a human has looked at the version history,
`resolve` records that decision (read-only, with the agent's current observation); a fresh
`plan` is then needed before `apply` touches it again. A clean `rolled_back` also ends the
pending state.

### `resolve`

Read-only towards the stack. Records `resolved` for one listed agent with its current
observation; it changes nothing on the agent. Use it only after reviewing the version history
of an agent left with `manual_review_version_history`. A `resolve` settles the agent's pending
intent, so it is refused while a `writing` intent is still unsettled: one no run has examined
yet (an interrupted apply), or one a later apply reached but could not settle (it left the
write `write_unconfirmed`, could not read the agent, or found the stack without the
precondition); the refusal names which. Run `apply` first,
which reconciles it without writing (`reconciled_intent`, or `unresolved_intent` for the review
the `resolve` then records). An intent is never settled just because the agent reads unchanged:
the PATCH it stands for may still be in flight.

**What settles a pending write.** An intent left `write_unconfirmed` is settled only by:

1. a write of this tool that landed on a response confirming the precondition (`applied`): a
   migration, or a restore (automatic or `rollback`);
2. a reconciliation by `apply` (`reconciled_intent`, the version arithmetic described above, or
   `unresolved_intent`, which hands the agent to a review that only `resolve` clears);
3. a `resolve` by the operator, once nothing is pending.

No record that wrote nothing settles it, in `apply` or in `rollback`: a read or capability
check that failed, a block, a write of its own that was refused (`write_rejected`,
`retry_refused`, `revision_unknown`), or a `rollback` whose restore did not land (refused,
`429` twice, a re-read without the precondition, `parameter_model_changed`). The refused
writes and restores record `earlier_write_unconfirmed`, so the next `apply` still reconciles
the earlier write. Likewise, a review asked by a failure is not cleared by a later run that
could not read the agent: only `resolve` clears it. A write refused outright (a 4xx) whose
re-read then fails asks no review by itself (`write_rejected:<code>,read_failed:<code>`):
nothing was written, and the next run decides on its own read, under the precondition; a `409`
(`write_rejected:precondition_failed`) is the exception, since it proves another writer changed
the agent, and records `state_changed_after_failed_write` with
`manual_review_version_history` as it does when the re-read succeeds. Run `resolve` only once the proxy's request
timeout has passed since the last unconfirmed write: a review asked by `unresolved_intent` (an
owner edited the agent after a lost answer) settles that write, so a late PATCH landing after
the `resolve` reads as the agent's own state, and the next `apply` skips it as already on the
target.

The conclusion that a 4xx wrote nothing is an operational assumption about the fork's handler
and the request path, not something the CLI can verify. A proxy, Cloudflare, Worker, mixed
deployment, or other intermediary must not return a 4xx after forwarding a request that can
still write. Likewise, retrying 429 assumes the response means no handler saw that attempt.
If these guarantees cannot be established for the whole path, do not run the migration; an
apparently rejected request may otherwise land later and invalidate the recovery decisions.

When that `apply` cannot reconcile, nothing is written and the refusal stays:

- **The agent reads unchanged and the stack lacks the precondition** (`probe_failed`): deploy
  the version with the precondition, then `apply` reconciles (a new write, warned
  `rewrote_over_unconfirmed`, when the agent still reads unchanged; wait out any PATCH in
  flight first).
- **The operator lost EDIT on the agent** (`read_failed:http_403`, or `http_404` when the agent
  is gone from the operator's view): restore the grant, or run with an account that has it.
- **The agent reads unchanged but its write keeps being refused**
  (`write_rejected:<code>,earlier_write_unconfirmed`, for example `http_403` or `http_400`):
  nothing of this run landed, and the earlier write is still pending, so `resolve` stays
  refused. Fix the cause of the refusal (the grant, the payload or the stack), wait out the
  proxy's request timeout, run `verify`, then `apply`: it rewrites the agent (warned
  `rewrote_over_unconfirmed`) or reconciles the earlier write if it landed meanwhile. Until
  then, leave the agent out of the run as below.
- **To carry on with the other agents meanwhile:** `apply --only <the others>`, or take the
  agent out of the list (a new list needs a new `plan`), leaving it to its version history
  and the trail. Raising `--max-failures` lets a run go on past failures that wrote nothing
  and stop nothing: a failed read (`read_failed`), a rejected first write
  (`write_rejected:<code>`, including two `429`) or a rejected restore (`rollback_rejected`).
  It never lets a run past `probe_failed`, `retry_refused`, an unconfirmed write or any other
  abort, which stop the run whatever the budget.

### `verify`

Read-only, over **every agent of the list**. Each one's latest action in the trail (same stack,
origin, tenant and key) must be `migrated` or `skipped` as already on the target, recorded for
the list's `from` and `target` (`target_mismatch` otherwise); the agent must open, be on the
target in `model` and in `model_parameters.model` when set, the stack must serve the target, and
it must keep every preserved facet against the record's observation (a skip recorded one too;
`no_baseline` warns only when it did not). Any listed agent without such a record fails
(`not_migrated:<outcome>`, `unresolved_intent`, `digest_key_mismatch`), so an empty, foreign or
partial trail never certifies a stack, and a pending manual review (`not_migrated:blocked`)
never verifies.

### `rollback`

Restores one agent from its latest migration record: the latest `migrated` (or `writing`)
apply record, looking past later no-op applies (`skipped`, for example after the canary is
included in the fleet run), blocks and unconfirmed failures. A clean `rolled_back` or a
`resolved` recorded since is refused (`record_not_migrated`) instead of restoring from a
migration already undone or accepted. The record must belong to this list's stack, origin,
tenant and key, and match the list's `from` and `target`. Writes only `{ provider, model }`
with the precondition of the agent as just read, so edits made after the migration survive
(`edited_since_migration` warns) and a late migration write cannot land after it. Refused when
the agent is no longer on the target or its `model_parameters.model` changed; never reported
`rolled_back` when another write landed meanwhile. The read its PATCH is decided on must
announce the precondition (`probe_failed:precondition_unsupported`, nothing sent, otherwise). A rollback
settles the apply it undid: the next `apply` does not reconcile that apply's intent again nor
ask for a review of the tool's own change; it needs a fresh `plan`, as for any changed agent.
Like `apply`, it records a `writing` intent
(mode `rollback`) before its PATCH, so a rollback interrupted after the PATCH leaves the trail
saying the tool sent it: `verify` then fails with `unresolved_intent` until the agent is
reviewed, rather than reporting a migration that the stack no longer shows.

## Reason codes

Blocks: `not_found`, `source_mismatch`, `target_not_in_catalog`, `legacy_ocr_resource`,
`parameter_model_stored`, `effort_adjusted_by_target`, `sampling_unsupported_by_target`,
`target_capabilities_unknown`, `provider_change_with_parameters`, `not_planned`,
`changed_since_plan`, `plan_target_mismatch`, `manual_review_pending`, `record_not_migrated`,
`record_out_of_scope`, `record_not_in_list`, `digest_key_mismatch`, `not_on_target`.

Warnings: `sampling_support_unknown` (the capability table lists the target's support for a
set sampling parameter as unknown; the runtime keeps it), `provider_changes`,
`has_subagents_or_edges`, `has_mcp_tools`, `has_actions`, `edited_since_migration`,
`no_baseline`, `rewrote_over_unconfirmed` (this run's write landed, or may have, on an agent
whose earlier write was never confirmed and could still land; only on the record of that
write).

Failures: `read_failed:<code>`, `probe_failed:precondition_unsupported`,
`retry_refused:precondition_unsupported`, `write_rejected:<code>`,
`uncertain_write:<code>`, `unconfirmed_write:<code>`, `rollback_unconfirmed:<code>`,
`unverified_write:<code>`, `write_unconfirmed`, `earlier_write_unconfirmed` (this run's write
was refused, nothing of it landed, and an earlier write is still unconfirmed),
`state_changed_after_failed_write`,
`write_rejected:precondition_failed`, `precondition_not_applied`, `revision_unknown`,
`trail_write_failed` (the run stops),
`intent_target_mismatch`, `target_mismatch`,
`unresolved_intent`, `state_changed_after_intent`, `model_not_applied`,
`parameter_model_changed`, `parameter_model_not_target`, `preserved_changed:<facet>`,
`version_not_recorded`, `concurrent_write`, `rollback_*`, `not_migrated:<outcome>`,
`manual_review_version_history`.

A blocked agent is an exception for a human decision: fix it in the editor (for example, clear
`model_parameters.model` or set a reasoning effort the target accepts) or leave it on its
model, and record why.

## Runbook per stack

Preconditions, all outside this tool: security committee sign-off, a per-stack plan, a dump of
the `agents` collection taken in the window, owner approval of the list, the stack running a
version that answers `X-Agent-Precondition` (the tool stops otherwise), and the window itself.

1. `plan`. Review every `blocked` and every warning; resolve or remove each from the list.
   Repeat until `plan` exits `0`. The last `plan` is what `apply` will hold the agents to.
2. Dump `agents` (with versions) and keep it with the trail and its key.
3. Canary: `apply --only <one agent>`, then the functional test below for it.
4. Fleet: `apply` for the rest, one stack at a time, in business hours.
5. `verify` for the stack: exit `0` means every listed agent is migrated (or was already on the
   target), on the target and unchanged since its record. Count before/after from the trail.
   An agent left with `manual_review_version_history` is reviewed in its version history,
   then `resolve`d, re-planned and applied, or left as an exception.
6. Functional test and 24 h watch. Any agent that fails is rolled back alone with `rollback`
   and becomes an exception with its reason.

### Functional test after migrating a stack

Run with an account that already has access (or a temporary read grant removed at the end):

- Every agent used in the last 30 days: one short, typical question each; the answer arrives
  without error.
- Agents with a tool or knowledge base: the question must trigger the tool (`file_search`,
  MCP, action), and the answer shows it ran.
- Unused agents: one sample per distinct configuration (tool set, files, MCP, subagents).
- Watch errors for 24 h filtered by the migrated `agent_id`s.

These calls spend provider credit and run only inside the approved window.
