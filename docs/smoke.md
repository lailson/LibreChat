# Post-deploy smoke and sentinels

Two workflows check a deployed tenant through a real browser, logged in with the shared smoke
account. The labschat-ansible smoke gate (`scripts/smoke-gate.sh`) dispatches a host’s domains
together and waits for every verdict; the subsequent sentinel warming remains serial.

| | `labschat-browser-smoke.yml` | `labschat-sentinelas.yml` |
|---|---|---|
| Script | `scripts/browser-smoke.cjs` | `scripts/sentinelas.cjs` |
| What it proves | The SPA mounts; login, user and conversation list; the service worker; a file-only turn (incident 2026-10-02) | `file_search` finds a fact in a file, an agent's context file reaches the model, and one model per provider answers (incident labschat-ansible #249, the 0.7 RAG outage) |
| Triggers | Daily cron (production) and dispatch | Dispatch only: it spends the tenant's provider key (owner decision 21/10) |
| Run name | `labschat-browser-smoke <url> [<nonce>]` (dispatch) | `labschat-sentinelas <url>` |
| `timeout-minutes` | 20 | 30 |
| Gate `run_budget` | 1350 s (20 × 60 + 150) | 1950 s (30 × 60 + 150) |

## Dispatch identity and runner

The browser smoke targets `[self-hosted, smoke]`, and **requires a dedicated runner registered with
only that label** (`runner-smoke`). `runner-1` (`labschat-ci-1`, `/opt/runner-1`) serves the
`[self-hosted, labschat]` CI jobs (17 in this repository alone), shared since 2026-11-10 with
`thereza-wsl`, a personal machine added to drain the queue. Do not touch it:

- giving it `smoke` puts the smoke in the same queue as the CI, so the ten-minute acceptance cannot
  hold;
- removing `labschat` from it leaves the CI to `thereza-wsl` alone, which may be asleep, and the
  `trusted` jobs (release gate, image push, sentinels) with no runner at all.

The sentinels target `[self-hosted, labschat, trusted]`: `trusted` is carried by `labschat-ci-1`
only, so `SMOKE_USER`/`SMOKE_PASS` never reach `thereza-wsl`. Until that label is on `labschat-ci-1`,
a sentinel dispatch waits in the queue with no runner.

While no dedicated runner is online, the ten-minute acceptance does not apply, and the scheduled run
and every gate dispatch wait in the queue with no runner to take them.

**Order:**

1. `runner-smoke` online with `[self-hosted, smoke]`. The installation, as its own systemd service on
   the owner's host, is in labschat-ansible `docs/labschat/deploy.md`.
2. Merge this workflow.
3. Merge the companion labschat-ansible gate.
4. Measure a verdict within ten minutes while normal CI is saturated.

The label stays in this workflow on purpose: merging before step 1 is what the order forbids, not
something the label should hide. Workflow changes do not provision a runner or prove queue latency.

The gate supplies a random `nonce` per dispatch. The run title contains it, and the first step writes
it alongside `github.run_id` to the log and summary. Dispatches without a nonce retain the legacy title during the two-repository rollout, while the
log and summary use the unique run ID. Scheduled titles retain their stable target key for workflow-watch's failure streaks. Merge this
workflow before the companion labschat-ansible gate; validate their contract with
`make smoke-contract FORK_DIR=/path/to/labschat` from that repository.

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
  senai and sesi, are different groups. The browser gate dispatches these domains together;
  message admission still follows the shared-account checks below.
- **Credentials** are typed only on hosts in `SMOKE_HOSTS_PERMITIDOS`, and only over HTTPS.
- **Calls come from the page.** Every API call is a `fetch` inside the browser, so it carries the
  browser's User-Agent; a call without one is banned immediately.
- **Messages are serial: one contract for every message.** The browser smoke's pass 4 and every
  sentinel question go through `turnoComVez` (`scripts/lib/smoke.cjs`):
  1. Before sending, the account must have no active generation (`GET /api/agents/chat/active`).
     The job waits; if the list doesn't empty, it fails without sending and never stops a job it
     didn't create.
  2. After the send, the job identifies its generation by the `/c/<uuid>` route. If the route
     never appears, it adopts the only new job on an account that was confirmed empty before the
     send; with two or more new jobs it adopts none.
  3. A turn that doesn't close (deadline, error on screen) is stopped by the job that sent it,
     which confirms the account is free before leaving or sending anything else.
- **Own requests are marked.** API calls the scripts make from the page carry an
  `x-smoke-proprio` header, so the Bearer capture only follows the SPA's own traffic and never
  re-records a stale token.
- **The error signature is read from the visible conversation area:** `main` plus toast and alert
  containers (`role=alert|status`, `aria-live`). A tree walker skips `nav` and `aside` (whose
  sidebar lists old conversation titles) and anything hidden, such as a dismissed toast still in
  the DOM, and reads only visible text.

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

The fixture is uploaded with `endpoint: agents` and the agent's id, as the client's agent panel
does, so the upload goes through the same routing and filters as a user's
(`packages/api/src/files/upload/routing.ts`).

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

**The gate reads the verdict artifact, not the annotations.** Every run uploads
`sentinelas-veredito` (`sentinelas-veredito.json`), even when it fails:

```json
{
  "codigo": 3,
  "veredito": "nao_verificado",
  "url": "https://app.labschat.ai",
  "digest": "sha256:…",
  "itens": { "vermelhos": [], "configuracao": [], "naoVerificados": ["..."], "conferidos": ["..."], "avisos": [] },
  "evidencias": [{ "alvo": "file_search", "conversaId": "...", "url": "https://.../c/..." }]
}
```

`veredito` is one of `verde`, `vermelho`, `configuracao` or `nao_verificado`.
`digest` is the image the dispatcher says the target serves — the workflow's `digest` input,
which labschat-ansible's deploy fills with the pin it just applied — or `null` when absent or not
`sha256:<64 hex>`. It is what binds a verdict to an image: labschat-ansible's `make promote`
refuses to promote a pin unless the latest run for every app of the source ring is `verde` with
that same digest, so a manual dispatch (no digest) never authorizes a promotion. The same verdict goes
to the run's step summary. If the artifact is missing, the job died before the script and the
gate treats it as an infrastructure failure. The annotations are for humans only: the runner adds
its own ("Process completed with exit code 3."), so a contract can't rely on "only these
annotations". Annotation text is escaped as the workflow-command spec requires (`%`, `\r`, `\n`).

When several apply, red (1) wins over configuration (2), which wins over not verified (3).
Exits 1, 2 and 3 all conclude the job as `failure`, because Actions has no yellow conclusion; the
gate tells them apart through the artifact.

### Evidence

A red question keeps the conversation of its last attempt as evidence. The conversation is
renamed `zz-sentinela-evidencia <target> <time>`, and its id and URL go into the red item and the
verdict's `evidencias`. Green and not-verified questions delete their conversations, and so do
earlier attempts. At the end of each run, the cleanup never deletes this run's evidence. Of the
evidence left by earlier runs, it keeps the most recent and deletes the rest.

A red failure is labeled `[provedor]` only when the error the app saved identifies the model call
(`upstream_model_error`, `model_rate_limit`, `model_stream_closed`, `model_stream_stalled`). That
covers a provider 429 or 5xx, and a stream that stalled after some tokens. The structured `error`
part decides the label even when partial text was saved next to it. Everything else is `[produto]`: generic 5xx, connection resets, a
bare 429, and tool errors such as a rag_api 500 during `file_search`. The label only says where to
look; there is no bypass.

### Time

The script runs against an absolute deadline counted from **the start of the job**. The
workflow's first step records `SENTINELAS_INICIO_JOB` (epoch seconds), and the sentinels must end
by that instant + 30 min, minus:
- **90 s for what runs before that step,** including the runner's "Set up job";
- **a 105 s exit reserve:** 15 s to stop the run's own generation, and 90 s for the screenshot,
  closing the browser and uploading the verdict and screenshot artifacts.

So the verdict artifact always uploads before `timeout-minutes`. A slow setup shortens what the
sentinels get and never pushes the job past it. Without that variable (local use), the deadline
is 26.75 min from the script's start.
- **What consumes it.** The browser launch (explicit 30 s timeout), the cold login, the initial
  reads and the fixtures all come out of that deadline. The deadline is passed down to the shared
  helpers (`entrar`, `sondarAte`, `esperarTurno`, `turnoComVez`), and none of their waits passes
  it. The cold login's worst case is computed from `SMOKE_TIMEOUT_MS` and the 30 s action timeout.
- **If the deadline arrives mid-question,** the question is "not verified", not red. Before
  leaving, the job stops its own generation within the reserved 15 s, so the next run in the
  group doesn't find a stray job.
- **A login or Bearer wait cut by the deadline** is "not verified" too: the timeout came from the
  deadline, not from the target.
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
  | **Total** | **~1598 s, against a 1605 s deadline** |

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
