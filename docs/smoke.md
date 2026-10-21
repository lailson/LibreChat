# Post-deploy smoke and sentinels

Two workflows check a deployed tenant through a real browser, logged in with the shared smoke
account. The labschat-ansible deploy gate (`scripts/smoke-gate.sh`) dispatches both, one domain at
a time, and waits for each run.

| | `labschat-browser-smoke.yml` | `labschat-sentinelas.yml` |
|---|---|---|
| Script | `scripts/browser-smoke.cjs` | `scripts/sentinelas.cjs` |
| What it proves | The SPA mounts; login, user and conversation list; the service worker; a file-only turn (incident 2026-10-02) | `file_search` finds a fact in a file, an agent's context file reaches the model, and one model per provider answers (incident labschat-ansible #249, the 0.7 RAG outage) |
| Triggers | Daily cron (production) and dispatch | Dispatch only: it spends the tenant's provider key (owner decision 21/10) |
| Run name | `labschat-browser-smoke <url>` | `labschat-sentinelas <url>` |
| `timeout-minutes` | 20 | 30 |
| Gate `run_budget` | 1350 s (20 × 60 + 150) | 1950 s (30 × 60 + 150) |

## Shared rules

- **One run per target at a time.** Both workflows use the concurrency group
  `smoke-<url>`, which is repository-wide, without `cancel-in-progress`. The two workflows share
  the smoke account, whose limit is 2 simultaneous messages; violations count towards a ban. A
  run waiting in the group is `pending`, and the gate counts that as queue time, not as a red
  smoke.
- **One pending run per URL.** GitHub keeps only one pending run per concurrency group, so a third
  dispatch for the same URL (for example a manual one) cancels the run that was waiting. The gate
  handles that case: when its own run is cancelled before it starts, it dispatches once more.
- **Canonical URL.** The group key is the raw URL, so the first step (`scripts/smoke-url.cjs`)
  refuses anything but `https://<lowercase host>`, with no port, path, trailing slash or query.
- **Two hostnames, one backend.** Domains served by the same app and database, such as fiepi's
  senai and sesi, are different groups. They don't overlap only because the gate dispatches a
  host's domains one after another.
- **Credentials** are typed only on hosts in `SMOKE_HOSTS_PERMITIDOS`, and only over HTTPS.
- **Calls come from the page.** Every API call is a `fetch` inside the browser, so it carries the
  browser's User-Agent; a call without one is banned immediately.
- **Messages are serial.** Before sending, a job confirms the account has no active generation
  (`GET /api/agents/chat/active`). A turn that doesn't close (deadline, error on screen) is stopped
  by the job that sent it, which then confirms the account is free before sending anything else.
  The job identifies its generation by the `/c/<uuid>` route. If the route never appears, it
  adopts the only new job on an account that was confirmed empty before the send; with two or
  more new jobs it adopts none and fails.
- **The error signature is read from the conversation area:** `main` plus toast and alert
  containers (`role=alert|status`, `aria-live`), excluding `nav` and `aside`, whose sidebar lists
  old conversation titles.

## Sentinels

### Manifest

The gate builds the manifest from the inventory and passes it as the `sentinelas` input. The
workflow forwards it through an env var and never interpolates it in a shell.

```json
{ "specs": ["<spec>", "..."], "agente": "<spec>", "capacidades": ["file_search", "contexto"] }
```

- **`specs`:** 1 to 3 names from the tenant's `modelSpecs` catalog, the cheapest of each provider.
  Each spec must have a provider `endpoint` and `model` in its preset; the saved `model` of the
  answer is how the run proves which model replied.
- **`agente`:** the spec that drives the sentinel agents. It defaults to the first spec.
- **`capacidades`:** defaults to both; `[]` checks only the models. Tenants with
  `modelSpecs.enforce: true` reject non-spec agents and must use `[]`.

### Agents

The sentinel agents are named `zz-sentinela-<capability>-<hash8 of the fixture>` and described as
"teste automático Capybara Labs — não usar". They are owned by the smoke account and not shared,
so client USERs don't see them; ADMINs do. The fixtures live in `scripts/sentinelas/fixtures/`.

Provisioning is idempotent:
- **Reuse:** an agent with its file is reused.
- **Recreate:** a new fixture hash creates a new agent, and the old one is deleted with its
  files. An agent still marked "provisão em andamento" is never adopted; it is deleted with its
  files and recreated.
- **Never recreated:** a finished agent that lost its files is a red product failure. An existing
  sentinel that fails verification is not recreated either, since recreating reindexes and would
  hide the regression. Delete it by hand after understanding the cause.

### Exit codes and labels

| Exit | Meaning | Annotation title |
|---|---|---|
| 0 | Everything checked | — |
| 1 | Red: a defect on the target | `sentinelas-vermelho` |
| 2 | Configuration, or the script's own execution error. Configuration covers a malformed manifest; a manifest that doesn't match the target's catalog (a spec missing from it, a spec without a provider `endpoint`/`model`, an `agente` spec that can't drive agents, `capacidades` on an `enforce: true` tenant, a target without `modelSpecs`); missing credentials; a host outside the list; or a `SMOKE_TIMEOUT_MS` the deadline can't hold | `sentinelas-configuracao` |
| 3 | Nothing red, but some step was **not verified for lack of time** | `sentinelas-nao-verificado` |

When several apply, red (1) wins over configuration (2), which wins over not verified (3).
Exits 1, 2 and 3 all conclude the job as `failure`, because Actions has no yellow conclusion. The
gate tells them apart through the run's check-run annotations: a run whose only annotations are
`sentinelas-nao-verificado` is "not verified", not a red smoke.

A red failure is labeled `[provedor]` only when the error the app saved identifies the model call
(`upstream_model_error`, `model_rate_limit`, `model_stream_closed`, `model_stream_stalled`). That
covers a provider 429 or 5xx, and a stream that stalled after some tokens. The structured `error`
part decides the label even when partial text was saved next to it. Everything else is `[produto]`: generic 5xx, connection resets, a
bare 429, and tool errors such as a rag_api 500 during `file_search`. The label only says where to
look; there is no bypass.

### Time

The script runs against an absolute deadline: 30 min minus setup (90 s) and closing slack
(60 s), so 27.5 min from its start.
- **What consumes it.** The browser launch (with an explicit 30 s timeout), the cold login, the
  initial reads and the fixtures all come out of that deadline. The cold login is computed from
  `SMOKE_TIMEOUT_MS` and the 30 s action timeout, not fixed.
- **Gating.** Each stage (one capability's provisioning, one question attempt, one cleanup)
  starts only if its worst case fits in what is left. The worst cases are computed from the
  explicit waits in `TEMPOS` (`scripts/lib/sentinelas.cjs`). Opening `/c/new?…` is a full SPA
  load, so it uses the first-load deadline (45 s), not the shorter in-page UI wait.
- **`file_search` reserves both attempts.** It goes first, and it starts only if provisioning plus
  two attempts fit. The first search after a deploy can reindex for about 150 s.
- **Guaranteed fit.** The mandatory path (`custoDoCaminhoObrigatorio`) fits the deadline even in
  the worst case:

  | Step | Worst case |
  |---|---|
  | Browser | 35 s |
  | Cold login | 320 s |
  | Initial reads | 10 s |
  | Fixtures | 1 s |
  | `file_search` provisioning | 310 s |
  | Two `file_search` attempts | 2 × 461 s |
  | **Total** | **~1598 s, against a 1650 s deadline** |

  The script refuses to run (exit 2) if `SMOKE_TIMEOUT_MS` breaks this, and
  `scripts/sentinelas.selftest.cjs` fails if the numbers stop fitting.
- **What doesn't fit.** A stage that doesn't fit becomes "not verified" (exit 3), never red.
- **Retries.** Each question gets one retry in a new conversation when the turn closed but
  failed. Turns that never closed, and provider errors, are not retried.

## Proofs

- **`scripts/sentinelas.selftest.cjs`** needs no network or browser and runs in the CI `changes`
  job, `local-ci.sh` and `precheck.sh`. It covers the manifest, provisioning against an
  in-memory API, the executor on fake pages, worst-case timing, the exit codes of
  `scripts/sentinelas.cjs`, and the invariants of both workflows.
- **`scripts/browser-smoke.selftest.cjs`** needs playwright. It covers the attachment selector
  and the in-page halves (`criarApi`, `conversar`).
