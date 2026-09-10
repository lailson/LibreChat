---
name: model-config
description: Add, remove or price a model on a LabsChat tenant, and prove afterwards that it routed and billed correctly. Use when a tenant should offer a new model, when a model is missing from a menu, when billing looks wrong, when a user reports a model identifying itself as something else, or when deciding whether a change needs a new image release.
---

# model-config

A model only reaches a user if it passes **every** layer below. Miss one and
LibreChat does not error — it degrades quietly, and the tell is in the database,
never in the UI.

## The layers

| # | Decides | Where it lives | Scope |
|---|---|---|---|
| 1 | price and context window | the price table (`tx.js` or `tx.ts`, see below), `packages/api/src/utils/tokens.ts` — **compiled into the image** | every tenant |
| 2a | which endpoints exist at all | `ENDPOINTS` in the tenant's `.env` | one tenant |
| 2b | which models each endpoint serves | `OPENAI_MODELS`, `ANTHROPIC_MODELS`, `GOOGLE_MODELS`… | one tenant |
| 2c | providers outside the built-in list | `endpoints.custom` in the tenant's yaml | one tenant |
| 3 | what the user sees | `modelSpecs.list` in the tenant's yaml | one tenant |
| 4 | whether the user can leave the menu | `interface.modelSelect` and friends | one tenant |

Layers 2–4 are generated from the Ansible inventory, which lives in a separate
repository (`TheCapybaraLabs/labschat-ansible`) and cannot be checked from this
checkout: `model_catalog.yml` holds every spec once, and each tenant's
`host_vars` selects from it — `enabled` builds the menu, `available` builds the
`*_MODELS` vars. Never hand-edit the rendered files on a box; the next converge
discards it.

**Layer 1 cannot be edited on a VPS.** Price and context window are source code.
A model with no entry in the price table still answers; it is the billing that
is wrong.

**Mind WHICH file the table is, because it moved.** On the 0.8.4 base it is
`api/models/tx.js`; on 0.8.5 it is `packages/data-schemas/src/methods/tx.ts`,
and the old path does not exist there. Editing the one the running image does
not read is a silent no-op — and naming both paths is not enough to prevent
that, so check which one the tree has before you edit:

```
ls api/models/tx.js packages/data-schemas/src/methods/tx.ts 2>/dev/null
```

Both paths in ONE `ls`, and the reason is that `a || b` cannot answer the
question: it short-circuits on the first hit, so a half-merged tree carrying
both prints the 0.8.4 path and looks exactly like a 0.8.4 tree — the one state
this check exists to catch is the one it would hide.

One line back is the answer. Two means something is half-merged and neither is
safe to edit yet. None means you are not at the repository root. Everything
below says "the price table" for whichever of the two this tree has.

So: adding a model already priced in the running image is a config change.
Adding one that is not is a release — commit, tag `vX.Y.Z`, wait for
`labschat-image.yml`, bump `labschat_image_tag`, then converge.

**One hard constraint: the image that prices a model must be running before any
user can reach it.** Nothing enforces this, and getting it wrong is invisible —
the model answers perfectly while every call bills wrong.

Beyond that, `image → .env → showcase → recreate` is a convention rather than a
requirement. Editing `.env` and the showcase in either order changes nothing:
both are inert until the process restarts, since the config is cached in memory
and never invalidated at runtime. The two do differ in what they need to take
effect — the yaml is bind-mounted and reloads on a plain restart, while `.env`
is only read when the container is created.

A promotional rate never goes in the price table. The table carries the
standard rate, which outlives the promo; the promo goes in a comment next to
the entry and in a dated reminder. There is no date-aware pricing, so encoding
the promotional figure means someone must remember to change it back.

## Three ways this fails silently

Each was observed in production. None surfaces in the UI or a healthcheck.

**A YAML that does not parse boots the app with no configuration at all.**
`loadYaml` returns the exception rather than throwing, so `loadCustomConfig`
returns `null`, `app.js` does `?? {}`, and the container comes up **healthy**
with no `modelSpecs`, no `interface`, `modelSelect` back to its `true` default
and every model in `.env` reachable. It does log at `error` — but nothing exits,
nothing restarts, and the healthcheck is green, so the log is the only signal.
A schema error, by contrast, exits 1. Never set `CONFIG_BYPASS_VALIDATION=true`:
it turns that clean exit into this silent boot.

**A spec whose *built-in* endpoint is missing from `ENDPOINTS` serves a different
model under the promised label.** Observed on the SEBRAE tenant on 2026-08-06:
the menu offered "Claude 4.5 Haiku" while `db.messages` recorded
`endpoint: openAI, model: gpt-5.4-mini`, billed at that model's own rate.

Built-in is load-bearing in that sentence. `orderEndpointsConfig` computes
`isCustom = !(currentEndpointKey in EModelEndpoint)` and drops only when
`!isEnabled && !isCustom` — so a **custom** endpoint survives `ENDPOINTS` never
naming it, which is why `Grok` and `Deepseek` work on tenants whose `ENDPOINTS`
lists neither. Listing every spec's endpoint there is not the rule; listing
every *built-in* one is.

The substitution happens on the client, before the request is sent, and every
step is a deliberate fallback:

`orderEndpointsConfig` drops the built-in endpoints absent from `ENDPOINTS` from
the merged config — it filters, it does not only sort. `getDefaultEndpoint` (called
by `useNewConvo`) then runs an OR-chain: `getEndpointFromSetup` finds nothing at
`endpointsConfig[spec.preset.endpoint]` and returns `null`, so it falls through
to the last-used endpoint and finally to the first defined one.
`buildDefaultConvo` builds the candidate models from *that* endpoint, and
`parseConvo` assigns `getFirstDefinedValue(models) ?? convo.model`.

Which is why the model was `gpt-5.4-mini` specifically: it is first in that
tenant's `OPENAI_MODELS`. The label survives because it comes from the spec,
which is still selected — only its endpoint and model were replaced underneath.

Nothing throws. `getProviderConfig` would reject an unknown provider, but it
never sees one: by the time the request arrives, the client has already
substituted a valid endpoint.

**A model with no entry in the price table is priced by `findMatchingPattern`,
which takes the longest matching shorter key** — a neighbour's real rate, not
`defaultRate`. Had `gpt-5.6-luna` shipped unpriced it would have resolved to
`gpt-5` and billed 1.25/10 against its true 0.2/1.2, roughly 7× over, at a
figure plausible enough that no cost report would look odd. It is priced now,
in the table; the example stands as the reason unpriced models must never reach
a tenant.

## Custom endpoints carry their own rate card

An endpoint declared under `endpoints.custom` may set `tokenConfig`, a per-model
rate card. `getMultiplier` short-circuits on it and never consults the price
table, so those models are priced entirely from tenant configuration. On the
LabsChat tenant, `openrouter/auto` bills 1.74/3.48 that way — a figure that
comes from that tenant's yaml, which is not in this repository, so it cannot be
checked from here.

It DOES have a table entry now — 0.87/1.74, which is the OpenRouter price of
`deepseek/deepseek-v4-pro`, the model the router mostly goes to (0.2.12's
re-read of the catalog; the entry existed since 0.2.11 at an older figure). The
number moves with that one and `pricing/provider-costs.yaml` asserts the pair,
because moving one and forgetting the other already happened once. That is the
point of the example rather than a correction to it: the card wins, so the two
numbers coexist and the tenant bills the older one. A PARTIAL card is worse —
every model it omits goes to `defaultRate` 6.00, not to `tx.js`.

A PARTIAL card is worse than none — every model it omits goes to `defaultRate`
6.00, not to the price table.

Treat those cards with the same care as the price table: they are billing
data, and they belong in the inventory, versioned.

## Capability and copy are one decision

A spec's `preset.web_search` and the `description` the user reads are a pair.
Move one without the other and the menu either promises browsing the model
cannot do, or hides a capability it has. Nothing validates this — both halves
are free text and a boolean in the same YAML block.

Observed on the SEBRAE tenant on 2026-08-07: a converge flipped Claude Haiku's
`web_search` from `false` to `true` while carrying the opposite description, and
the mismatch was invisible until someone diffed the rendered file against the
pre-converge snapshot.

The fleet has a convention, but it is two phrasings and not one. Most
`web_search: true` entries say "Busca na internet e lê o conteúdo das páginas em
tempo real"; the five Gemini entries say "Consulta o Google para trazer
informações atuais". Both mean browsing. Every `false` entry says "Responde com
base no que aprendeu, sem acesso à internet". Audit on meaning, not by grepping
one string — a string match flags all five Gemini entries as violations when they
are correct. Twenty entries take one pass.

The catalog is fleet-shared and there is no practical per-entry override:
`render-config.yml` deep-merges a tenant's `overrides.yml`, but `list_merge`
defaults to `replace`, so overriding one preset field means restating the
tenant's entire `modelSpecs.list`. Editing the shared catalog changes every
tenant that enables that model — check `host_vars/*/vars.yml` before assuming a
change is tenant-local.

## Asking the model what it is proves nothing

Models routinely misreport their own version — Claude Haiku 4.5 answering "Claude
3.5 Sonnet", GPT-5.6 Luna answering "GPT-5.2". Training data predates the
release. This is never evidence of a routing problem, and a correct answer is
never evidence of its absence.

## Verify in the ledger

```
docker exec -w /app <container> node config/verify-model-routing.js <model>
```

Exit `0` healthy, `1` divergent — the deploy gate — `2` no data, `3` error.

⚠ **It only runs in an image built on the 0.8.4 base.** The five scripts under
`config/` — this one, `check-pricing-errors.js`, `user-cost-report.js`,
`generate-cost-report-by-user.js`, `refund-pricing-errors.js` — all
`require('../api/models/tx')`, the path that does not exist on 0.8.5. There it
dies in MODULE_NOT_FOUND, and node exits **1** for that crash: the same code
this paragraph defines as "divergent". A gate built on the exit code reads the
crash as every model being mispriced; an operator reads it as a real routing
divergence and hunts a problem that is not there. Measured, not inferred. Until
the requires are repointed, on a 0.8.5 image this section does not apply.

It compares what the tenant's showcase promised against what `db.messages` recorded,
and the stored rate against what `getMultiplier` returns for the same inputs
production used.

Two things it needs that are easy to omit when reading rates by hand:
`inputTokenCount`, which gates the premium tier and comes from the sibling prompt
transaction **of the same `context`** — one message can carry several billed
pairs, and a `reasoning` completion is billed at a zero input count; and
`endpointTokenConfig`, without which any custom-endpoint model falls to
`defaultRate`.

## The dry-run is a real gate, within known limits

`TEST_HOST=<host> make lint` in `labschat-ansible` runs `--check --diff` against a
live host. The repo's own docs warn "check mode lies", which is true but not
uniformly, and the distinction is what makes it usable:

**The file diffs are faithful.** On the first real converge of the SEBRAE tenant
(2026-08-07) every rendered-file change the dry-run predicted happened, and
nothing it did not predict happened. That covers `.env`, `librechat.yaml`,
`docker-compose.yml` and the Caddyfile — where configuration risk actually lives.

**The docker tasks are not.** "Pull the release image" and "Recreate app" always
report `changed`, because check mode cannot ask the daemon. Read them as "will
happen", not as "will change something".

So: read the diff before converging a tenant, and treat an unexplained hunk as a
divergence nobody recorded rather than noise. A converge that reports more
changes than the diff explains is the signal worth stopping on.

Two mechanisms are easy to confuse here, and only one of them skips work. The
second converge that day touched 2 tasks against the first's 5 because
`template` reports `ok` when the content already matches — ordinary module
idempotency. The role's own fingerprint answers a different question: it compares
the rendered files against those the last **successful** deploy stamped in
`DEPLOY.json`, so a converge whose renders succeeded and whose container roll
then failed still owes a recreate next run. It forces work; it never skips a
render.

Scope the blast radius with the Makefile rather than running `site.yml` whole:
`config-sync` re-renders config and restarts, `deploy` handles the image roll, and
`os` / `base` / `caddy` are the baseline layers. Of those three only `os` runs
`apt dist-upgrade` and sets the hostname — `base` is docker and rclone, `caddy` is
the proxy. That one target is a different conversation on a client's box.

## Operational notes

`.env` is read when a container is **created**. `docker compose restart` reuses
the old environment — use `up -d`.

A container reports `running` roughly 30 seconds before the app finishes booting.
Wait for `Server listening` in the log, and check that `Custom config file
loaded:` appears — its absence is the empty-config failure above.

Pull the image before recreating, so the outage is seconds rather than minutes.

## Reference

`.claude/skills/merge-upstream/CUSTOMIZATION_MAP.md` records why the pricing
tables are fork-curated and must never take upstream's table wholesale. The
tenant inventory lives in `TheCapybaraLabs/labschat-ansible`.
