# Typecheck debt in data-schemas and api

Kanban card 497. Measured 2026-11-22 on `main` at `3d11fa101a` with `npx tsc --noEmit` in each
workspace (after `npm run build:data-provider` and the data-schemas build). The packages build
with `tsdown`, which emits without checking types, so none of this breaks a build or CI today —
it is debt that hides new errors in the same output. Nothing here is fixed by the PR that adds
this file; it only records the baseline and the plan.

| Workspace               | Errors | Files |
| ----------------------- | ------ | ----- |
| `packages/data-schemas` | 32     | 4     |
| `packages/api`          | 62     | 13    |

`packages/client` is at zero after card 497 (the one error, `DigitalOceanIcon` accepting a
numeric `className`, is fixed there).

## packages/data-schemas (32)

| File                                   | Count | Codes                                                    | Cause                                                                                                                                                                              |
| -------------------------------------- | ----- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/methods/tx.provider-cost.spec.ts` | 20    | TS2533, TS2345, TS18048, TS2339, TS7053, TS2538, TS18049 | spec indexes optional fixture data without narrowing                                                                                                                               |
| `src/methods/tx.ts`                    | 7     | TS1117 ×6, TS2322                                        | duplicate keys in the rate tables (upstream rows plus fork rows for the same model, e.g. `gemini-3.5-flash`); `cacheTokenValues` typed with a required `write` that some rows omit |
| `src/methods/tx.spec.ts`               | 3     | TS2532, TS18048                                          | possibly-undefined lookups                                                                                                                                                         |
| `src/methods/file.spec.ts`             | 2     | TS18048                                                  | `result.deletedFiles` possibly undefined                                                                                                                                           |

## packages/api (62)

| File                                                                  | Count | Codes          | Cause                                                                                           |
| --------------------------------------------------------------------- | ----- | -------------- | ----------------------------------------------------------------------------------------------- |
| `src/mcp/__tests__/MCPConnectionFactory.test.ts`                      | 27    | TS2741         | token-method mocks lack `deleteOtherInvites`, added to the interface by `b0af42b9f0`            |
| `src/mcp/__tests__/MCPConnectionFactory.oauthSdk.integration.test.ts` | 14    | TS2741, TS2345 | same mock gap                                                                                   |
| `src/utils/tokens.sync.spec.ts`                                       | 9     | TS7034, TS7005 | untyped `[]` accumulators                                                                       |
| `src/utils/tokens.ts`                                                 | 3     | TS2783         | `gpt-5.4-mini`, `gpt-5.4-nano`, `claude-fable-5` specified twice; the later entry silently wins |
| `src/mcp/__tests__/MCPOAuthTokenExpiry.test.ts`                       | 2     | TS2741         | same mock gap                                                                                   |
| `src/agents/marketplaceCategories.ts`                                 | 2     | TS2339         | `value` read from an object typed `{}`                                                          |
| `src/endpoints/openai/config.ts`                                      | 1     | TS2339         | `serverToolsStreaming` missing from the custom-params type                                      |
| `src/endpoints/openai/llm.spec.ts`                                    | 1     | TS2339         | `reasoning_effort` not on `OAIClientOptions`                                                    |
| `src/endpoints/openai/sol-luna.spec.ts`                               | 1     | TS2345         | nested token config passed where a flat one is typed                                            |
| `src/endpoints/pricing.spec.ts`                                       | 1     | TS2345         | same                                                                                            |
| `src/utils/parity.spec.ts`                                            | 1     | TS2345         | same                                                                                            |

## Plan

Production code first, because those errors can hide behavior, then specs:

1. **Duplicate keys** (`tx.ts` TS1117, `tokens.ts` TS2783). A duplicated key means one rate or
   context window is dead. Decide per model which value is right, delete the other, and add a
   test that pins the surviving value. Pricing changes go through the pricing gate, not this
   card.
2. **Types that drifted from data** (`cacheTokenValues` `write?`, `serverToolsStreaming`,
   `marketplaceCategories` `value`, the nested `EndpointTokenConfig`). Widen or fix the type at
   its declaration in `data-provider`/`data-schemas`, not with casts at the call site.
3. **Spec-only errors** (mocks missing `deleteOtherInvites`, untyped arrays, unnarrowed
   fixtures). Mechanical; one shared typed mock factory for the token methods removes 42 of the
   62 api errors.
4. **Gate.** Once a workspace reaches zero, add its `tsc --noEmit` to `static-checks` so the
   count cannot grow back.

One PR per workspace, each with the count before and after.
