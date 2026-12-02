# Agent model retarget (`config/retarget-agents.js`)

Moves an **explicit, operator-supplied list** of agents from one provider/model to another
through the app's own agents API. It never touches MongoDB directly: every write is the same
`PATCH /api/agents/:id` an editor's save sends, so the ACL middleware, the update validation
and the agent's version history apply unchanged.

Code: `packages/api/src/agents/retarget/` (engine, preconditions, HTTP gateway, trail, CLI).
`config/retarget-agents.js` only opens the browser session.

## Inputs and outputs (both local, never versioned)

The tool refuses a list or trail path inside any git working tree.

List (`list.json`), one per stack:

```json
{
  "stack": "canary",
  "target": { "provider": "<endpoint name>", "model": "<target model>" },
  "agents": [{ "id": "agent_<id>", "from": { "provider": "<endpoint>", "model": "<model>" } }]
}
```

Unknown keys, duplicate ids, more than 500 agents, and an entry whose `from` already equals the
target are rejected.

Trail (`trail.jsonl`): one JSON line per agent and mode, created `0600`, flushed per agent. A
record carries the stack label, agent id, outcome, reason codes, and an observation before and
after: provider, model, `model_parameters.model`, version count, `updatedAt`, and per-facet
**counts and SHA-256 digests** (`tools`, `mcp`, `files`, `graph`, `parameters`, `document`). No
name, instructions, author, contact, file id or credential is written.

## Session

The API rejects non-browser clients (`uaParser` logs a `non_browser` violation and bans the
account), so requests run inside a real headless Chromium context. Authentication comes from a
Playwright storage-state file of an account that already logged in through the UI:

```sh
export RETARGET_STORAGE_STATE=/local/path/state.json   # never inside a checkout
```

The tool calls `POST /api/auth/refresh` with it and keeps the access token in memory only.
`plan` and `verify` sessions refuse any non-GET request. Run from a checkout with dependencies
installed (`npm ci`, `npm run build:data-provider`, `npm run build:data-schemas`,
`npm run build:api`, `npx playwright install chromium`).

The account needs the agent CREATE permission (the PATCH route checks it) and EDIT on each
agent, or the agents-management capability bypass. `plan` already reads through the EDIT-gated
`/expanded` route, so an ACL gap shows up there as `read_failed:http_403` before any write.

## Modes

```sh
node config/retarget-agents.js plan     --list L --trail T --base-url https://stack
node config/retarget-agents.js apply    --list L --trail T --base-url https://stack --confirm <stack> [--only id,id] [--max-failures 0]
node config/retarget-agents.js verify   --list L --trail T --base-url https://stack
node config/retarget-agents.js rollback --list L --trail T --base-url https://stack --confirm <stack> --agent <id>
```

Exit codes: `0` every agent ended well, `1` usage or setup error (nothing written), `2` at least
one agent was blocked, failed, rolled back or not attempted.

### `plan` (dry-run)

Read-only. Reads the served catalog (`GET /api/models`) once, then each agent, and records
`planned`, `skipped` or `blocked` with reasons.

### `apply`

For each agent: read, re-check every precondition, write once, re-read, verify the
postconditions, and roll that agent back on any failure. The catalog is read before the first
write; if it cannot be read the run aborts with nothing written. After more than
`--max-failures` failures (default `0`) the remaining agents are recorded `not_attempted`.

The write is `{ provider, model }`, plus `model_parameters` with only `model` replaced when the
agent stored the old model there (the runtime and traces read `model_parameters.model` first).

### `verify`

Read-only conference for every agent whose latest trail record is `migrated`: the agent opens,
is on the target, the stack serves the target, and every preserved facet equals the
pre-migration digest.

### `rollback`

Restores one agent to the provider/model in its latest `migrated` record. Only provider/model
(and the parameter model) are written, so edits made after the migration survive; the record
warns `edited_since_migration` when they exist. Refused (`not_on_target`) when the agent is no
longer on the target.

## Invariants and how each is enforced

| Invariant                              | Enforcement                                                                                                                                                           |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Only listed agents change              | List is the only input; `--only` must be a subset; `--confirm` must equal the list's stack                                                                            |
| Dry-run writes nothing                 | `plan`/`verify` build a reader without a write method and a session that refuses non-GET                                                                              |
| Source is what was approved            | `source_mismatch` blocks when the agent is not on the listed `from`                                                                                                   |
| Target is served                       | `target_not_in_catalog` blocks when `GET /api/models` lacks the target under its provider                                                                             |
| Behavior is not silently rewritten     | `effort_adjusted_by_target`, `sampling_unsupported_by_target` and `provider_change_with_parameters` block                                                             |
| Tools, MCP, files, subagents preserved | Facet digests before vs after; any change triggers rollback                                                                                                           |
| No write side effect                   | `legacy_ocr_resource` blocks (the update handler converts a legacy OCR resource on any write)                                                                         |
| History recorded                       | Version count must be exactly +1; more is `concurrent_write`, none is `version_not_recorded`                                                                          |
| Idempotent                             | An agent already on the target is `skipped` with no write                                                                                                             |
| Safe retry                             | Reads retry on 429/5xx/network; a write is retried only after a re-read proves it did not land; a rejected write is never retried                                     |
| Fail closed                            | Unknown state, failed read after a write, or a rollback that cannot restore every facet ends as `failed` / `rollback_incomplete` with `manual_review_version_history` |

## Reason codes

Blocks: `not_found`, `source_mismatch`, `target_not_in_catalog`, `legacy_ocr_resource`,
`parameter_model_mismatch`, `effort_adjusted_by_target`, `sampling_unsupported_by_target`,
`provider_change_with_parameters`.

Warnings: `target_capabilities_unknown`, `sampling_support_unknown`, `provider_changes`,
`has_subagents_or_edges`, `has_mcp_tools`, `has_actions`, `edited_since_migration`.

Failures: `read_failed:<code>`, `write_rejected:<code>`, `uncertain_write:<code>`,
`unverified_write`, `state_changed_after_failed_write`, `model_not_applied`,
`parameter_model_not_applied`, `preserved_changed:<facet>`, `version_not_recorded`,
`concurrent_write`, `rollback_*`, `manual_review_version_history`.

A blocked agent is an exception for a human decision: fix it in the editor (for example, set a
reasoning effort the target accepts) or leave it on its model, and record why.

## Runbook per stack

Preconditions, all outside this tool: security committee sign-off, a per-stack plan, a dump of
the `agents` collection taken in the window, owner approval of the list, and the window itself.

1. `plan` against the stack. Review every `blocked` and every warning; resolve or remove each
   from the list. Repeat until `plan` exits `0`.
2. Dump `agents` (with versions) and keep it with the trail.
3. Canary: `apply --only <one agent>`, then `verify`, then the functional test below for it.
4. Fleet: `apply` for the rest of the stack's list, one stack at a time, in business hours.
5. `verify` for the stack. Count before/after: migrated records in the trail equal the agents
   `verify` reports `verified`.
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
