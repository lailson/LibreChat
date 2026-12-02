# Agent model retarget (`config/retarget-agents.js`)

Moves an **explicit, operator-supplied list** of agents from one provider/model to another
through the app's own agents API. It never touches MongoDB directly: every write is the same
`PATCH /api/agents/:id` an editor's save sends, so the ACL middleware, the update validation
and the agent's version history apply unchanged. The PATCH body is always exactly
`{ provider, model }`.

Code: `packages/api/src/agents/retarget/` (engine, preconditions, HTTP gateway, session, trail,
CLI). `config/retarget-agents.js` only supplies the Chromium launcher.

## What this tool does not guarantee: concurrent edits

`PATCH /api/agents/:id` has **no compare-and-swap** (no `If-Match`, no expected version or
revision). Between the tool's read and its write, an owner can save the same agent, and nothing
in the API lets the tool make its write conditional on "nobody wrote since". So:

- **Prevented by construction:** loss of any field other than `provider`/`model`. The tool never
  sends `model_parameters` (it replaces the whole object), and agents that store the model in
  `model_parameters.model` are blocked for a manual edit (`parameter_model_stored`).
- **Detected, not prevented:** an owner changing `provider`/`model` in that window. The version
  count then grows by more than one; the agent ends `failed` with `concurrent_write` and
  `manual_review_version_history`, the fleet halts, and **no automatic rollback is attempted**,
  because the tool cannot tell whose change came last. The owner's version stays in the
  agent's history and is restored by hand from there.
- **Also detected:** any other save in that window, because every write is followed by a
  re-read that compares the version count and every preserved facet. Only the ordering of the
  two writes on `provider`/`model` cannot be known.

Real prevention needs one of two decisions before the window:

1. **API change (preferred):** accept an expected revision on `PATCH /api/agents/:id` (for
   example `If-Unmodified-Since`/`expected_updated_at`) and pass it to `updateAgent`'s
   `findOneAndUpdate` filter, which already supports a revision filter for code environments;
   answer `409` on mismatch. The tool would then send it and treat `409` as "changed, skip".
2. **Operational exclusion, verifiable after the fact:** announce an edit freeze to the owners
   of the listed agents for the window. Its proof is in the trail: every `migrated` record has
   `after.version == before.version + 1`, `verify` warns `edited_since_migration` for any later
   write, and `apply` refuses any agent changed since the reviewed `plan` (`changed_since_plan`).
   This proves the freeze held; it does not enforce it.

## Inputs and outputs (all local, never versioned)

The tool resolves every path through symlinks and refuses a list, trail, key or session file
inside any git working tree, a path that is itself a symlink, and (for the key and session
files) anything but a regular, owner-only (`0600`) file.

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

Digest key (`trail.jsonl.key`): 32 random bytes, `0600`, created on the first run. The digests
are keyed so that someone holding only the trail cannot confirm a guess ("does this agent use
tool X?") by hashing candidates. The trail is still sensitive metadata (counts, ids, models):
keep both files protected, and never share the key with the trail.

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
as `write_rejected:http_403`.

## Modes

```sh
node config/retarget-agents.js plan     --list L --trail T --base-url https://stack
node config/retarget-agents.js apply    --list L --trail T --base-url https://stack --confirm <stack> [--only id,id] [--max-failures 0]
node config/retarget-agents.js verify   --list L --trail T --base-url https://stack
node config/retarget-agents.js rollback --list L --trail T --base-url https://stack --confirm <stack> --agent <id>
```

Exit codes: `0` every agent ended well; `1` refused before any agent was written (arguments,
scope, files, session, tenant); `2` at least one agent was blocked, failed, rolled back or not
attempted, or the run stopped part way. Only `1` guarantees this run wrote nothing.

### `plan` (dry-run)

Reads the served catalog (`GET /api/models`) once, then each agent, and records `planned`,
`skipped` or `blocked` with reasons. This is the reviewed decision `apply` is bound to.

### `apply`

For each agent: reconcile any unconfirmed earlier write, read, re-check every precondition,
require the latest `plan` record to say `planned` with the same version, revision and digests
(`not_planned` / `changed_since_plan` otherwise), **record a `writing` intent (fsynced)**, write
once, re-read and verify. The catalog is read before the first write; failing to read it aborts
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
intent's observation, a normal retry when the agent provably never changed, `failed` with
`unresolved_intent` otherwise. `rollback` also accepts a `writing` intent as its source.

### `verify`

Read-only, over **every agent of the list**. Each one's latest action in the trail (same stack,
origin, tenant and key) must be `migrated` (or `skipped` as already on the target, which warns
`no_baseline`); the agent must open, be on the target in `model` and in `model_parameters.model`
when set, the stack must serve the target, and a migrated agent must keep every preserved
facet. Any listed agent without such a record fails (`not_migrated:<outcome>`,
`unresolved_intent`, `digest_key_mismatch`), so an empty, foreign or partial trail never
certifies a stack.

### `rollback`

Restores one agent from its latest apply record, which must be `migrated` or `writing`, belong
to this list's stack, origin, tenant and key, and match the list's `from` and `target`. Writes
only `{ provider, model }`, so edits made after the migration survive (`edited_since_migration`
warns). Refused when the agent is no longer on the target or its `model_parameters.model`
changed; never reported `rolled_back` when another write landed meanwhile.

## Reason codes

Blocks: `not_found`, `source_mismatch`, `target_not_in_catalog`, `legacy_ocr_resource`,
`parameter_model_stored`, `effort_adjusted_by_target`, `sampling_unsupported_by_target`,
`target_capabilities_unknown`, `provider_change_with_parameters`, `not_planned`,
`changed_since_plan`, `record_not_migrated`, `record_out_of_scope`, `record_not_in_list`,
`digest_key_mismatch`, `not_on_target`.

Warnings: `sampling_support_unknown` (the capability table lists the target's support for a
set sampling parameter as unknown; the runtime keeps it), `provider_changes`,
`has_subagents_or_edges`, `has_mcp_tools`, `has_actions`, `edited_since_migration`,
`no_baseline`.

Failures: `read_failed:<code>`, `write_rejected:<code>`, `uncertain_write:<code>`,
`unverified_write`, `write_unconfirmed`, `state_changed_after_failed_write`,
`unresolved_intent`, `state_changed_after_intent`, `model_not_applied`,
`parameter_model_changed`, `parameter_model_not_target`, `preserved_changed:<facet>`,
`version_not_recorded`, `concurrent_write`, `rollback_*`, `not_migrated:<outcome>`,
`manual_review_version_history`.

A blocked agent is an exception for a human decision: fix it in the editor (for example, clear
`model_parameters.model` or set a reasoning effort the target accepts) or leave it on its
model, and record why.

## Runbook per stack

Preconditions, all outside this tool: security committee sign-off, a per-stack plan, a dump of
the `agents` collection taken in the window, owner approval of the list, the decision on
concurrent edits above (API change or announced freeze), and the window itself.

1. `plan`. Review every `blocked` and every warning; resolve or remove each from the list.
   Repeat until `plan` exits `0`. The last `plan` is what `apply` will hold the agents to.
2. Dump `agents` (with versions) and keep it with the trail and its key.
3. Canary: `apply --only <one agent>`, then the functional test below for it.
4. Fleet: `apply` for the rest, one stack at a time, in business hours.
5. `verify` for the stack: exit `0` means every listed agent is migrated, on the target and
   unchanged. Count before/after from the trail.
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
