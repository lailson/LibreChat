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
| 1 | price and context window | `api/models/tx.js`, `packages/api/src/utils/tokens.ts` — **compiled into the image** | every tenant |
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
A model with no `tx.js` entry still answers; it is the billing that is wrong.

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

A promotional rate never goes in `tx.js`. The table carries the standard rate,
which outlives the promo; the promo goes in a comment next to the entry and in a
dated reminder. There is no date-aware pricing, so encoding the promotional
figure means someone must remember to change it back.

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

**A spec whose endpoint is missing from `ENDPOINTS` serves a different model
under the promised label.** Observed on the SEBRAE tenant on 2026-08-06: the
menu offered "Claude 4.5 Haiku" while `db.messages` recorded
`endpoint: openAI, model: gpt-5.4-mini`, billed at that model's own rate.

The substitution happens on the client, before the request is sent, and every
step is a deliberate fallback:

`orderEndpointsConfig` drops any endpoint absent from `ENDPOINTS` from the
merged config — it filters, it does not only sort. `getDefaultEndpoint` (called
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

**A model with no `tx.js` entry is priced by `findMatchingPattern`, which takes
the longest matching shorter key** — a neighbour's real rate, not `defaultRate`.
Had `gpt-5.6-luna` shipped unpriced it would have resolved to `gpt-5` and billed
1.25/10 against its true 0.2/1.2, roughly 7× over, at a figure plausible enough
that no cost report would look odd. It is priced now, in `tx.js`; the example
stands as the reason unpriced models must never reach a tenant.

## Custom endpoints carry their own price table

An endpoint declared under `endpoints.custom` may set `tokenConfig`, a per-model
rate card. `getMultiplier` short-circuits on it and never consults `tx.js`, so
those models are priced entirely from tenant configuration. On the LabsChat
tenant, `openrouter/auto` bills 1.74/3.48 that way and has no `tx.js` entry at
all — a figure that comes from that tenant's yaml, which is not in this
repository, so it cannot be checked from here.

Treat those tables with the same care as `tx.js`: they are billing data, and they
belong in the inventory, versioned.

## Asking the model what it is proves nothing

Models routinely misreport their own version — Claude Haiku 4.5 answering "Claude
3.5 Sonnet", GPT-5.6 Luna answering "GPT-5.2". Training data predates the
release. This is never evidence of a routing problem, and a correct answer is
never evidence of its absence.

## Verify in the ledger

```
docker exec -w /app <container> node config/verify-model-routing.js <model>
```

Exit `0` healthy, `1` divergent — the deploy gate — `2` no data, `3` error. It
compares what the tenant's showcase promised against what `db.messages` recorded,
and the stored rate against what `getMultiplier` returns for the same inputs
production used.

Two things it needs that are easy to omit when reading rates by hand:
`inputTokenCount`, which gates the premium tier and comes from the sibling prompt
transaction **of the same `context`** — one message can carry several billed
pairs, and a `reasoning` completion is billed at a zero input count; and
`endpointTokenConfig`, without which any custom-endpoint model falls to
`defaultRate`.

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
