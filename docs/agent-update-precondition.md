# Conditional agent updates (`expected` on `PATCH /api/agents/:id`)

An agent update can carry a precondition: the write lands only if the stored agent still
matches what the caller read. The check runs inside the same `findOneAndUpdate` filter as the
write, so the database decides it atomically. Clients that send nothing keep today's
unconditional update.

## Contract

Request body: any agent update fields, plus an optional `expected` object with at least one of

| Field       | Meaning                                                                  |
| ----------- | ------------------------------------------------------------------------ |
| `updatedAt` | ISO timestamp of the `updatedAt` the caller read                         |
| `version`   | count of `versions` the caller read (the `version` field of reads)       |
| `provider`  | the provider the caller expects to replace                               |
| `model`     | the model the caller expects to replace (`null` matches a missing model) |

Unknown keys, an empty object, a negative or fractional `version`, a non-ISO `updatedAt` and an
empty `provider`/`model` are rejected with `400 Invalid request data`; nothing is written.
`expected` is removed from the body before validation and is never stored, in the agent or in
its version history.

Responses:

- **Success:** the usual `200` with the updated agent, plus the response header
  `X-Agent-Precondition: applied`.
- **Changed since the read:** `409` with
  `{ "error": "Agent changed since it was read", "details": { "code": "agent_precondition_failed", "fields": [...] } }`.
  `fields` names what differs now (`updatedAt`, `version`, `provider`, `model`), never the
  stored values. Nothing is written and no version is recorded. Re-read and decide again.
- A conflict may name `updatedAt` even when the request did not send it: another write landed
  between the server's own read and its write. Re-read and retry.
- **Not found / not allowed:** unchanged (`404`, `403`).

## Guarantees

- **Atomic:** with `expected`, the server pins the revision it read (`_id`, `updatedAt`, and the
  `versions` count) and every `expected` field in the write filter. Of several writers holding
  the same read, exactly one wins; the others get `409`.
- **History stays exact:** because nothing can land between the server's read and its write,
  the version entry it records describes the document it replaced.
- **Authorization first:** the route runs `canAccessAgentResource({ EDIT })` before the
  handler. A caller without EDIT gets the same `403` whether its `expected` matches or not, so
  the precondition cannot be used to probe an agent the caller cannot edit.
- **Tenant scope:** reads and the conditional write go through the tenant-isolation plugin; an
  agent of another tenant is "not found", whatever `expected` says.
- **Delayed writes:** a request that reaches the server late (lost response, retry, proxy)
  still carries the old revision, so it fails with `409` instead of undoing later writes.

## Limitations

- **Only conditional writers are protected.** A client that sends no `expected` (today's
  editor UI) still writes unconditionally and wins over anyone. The guarantee is that a
  conditional writer never overwrites a change it did not see, not that unconditional saves are
  prevented.
- **Revision resolution.** `updatedAt` has millisecond resolution and comes from each server's
  clock. The `versions` count closes a same-millisecond collision for every versioned write.
  A write that records no version (the store suppresses an exact duplicate of the newest
  version; operator-only updates such as file attachment use other methods) and lands in the
  same millisecond could go unnoticed; such a write changes nothing the newest version does not
  already hold, or touches only the fields those methods manage.
- **Other agent writers are not conditional.** File attachment and detachment, reverts,
  duplication and deletion use their own methods and do not accept `expected`. A conditional
  update still refuses to land after any of them, because they change `updatedAt`.
- **Agent Management API.** `PATCH /api/agents/v1/agents/:id` validates against a strict schema
  and rejects `expected` as an unknown field (`400 invalid_request`); it does not offer the
  precondition.
- **Mixed versions.** A server without this feature strips `expected` and applies the write
  unconditionally, without the response header. A client that needs the guarantee must treat a
  success without `X-Agent-Precondition: applied` as "not protected" and stop. To find out
  before writing, read the agent: on a server with the feature, the full agent read answers
  `X-Agent-Precondition: supported` with `Cache-Control: private, no-store`. That read is
  `GET /api/agents/:id/expanded` (EDIT permission), and `GET /api/agents/:id` for a reader who
  may edit the agent (EDIT on its ACL, or the agents capability), which is served the same full
  agent there. A VIEW-only reader gets the card on `GET /api/agents/:id`, without the header;
  servers before labschat#662 served everyone the full agent there by mistake. Probe on
  `/expanded`: a reader without EDIT is refused there rather than told the feature is absent.
  Check the header on the read each write is decided on, not once: servers of
  both versions can answer behind the same origin during a rollout. Do not probe with a PATCH:
  an older server can write even for a body with no update fields (its MCP permission gate
  rewrites `tools` for an author without the MCP permission). The header is a statement by the
  app over HTTPS; an intermediary that forges headers is outside this threat model.
- **Stored MCP tools.** A conditional update that does not name `tools` skips the MCP
  permission gate, so an author without the MCP permission keeps the MCP tools already saved
  on the agent; an unconditional save still strips them. This is the current behavior, pending
  a product decision.
