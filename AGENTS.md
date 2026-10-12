# LibreChat

## Project Overview

LibreChat is a monorepo with the following key workspaces:

| Workspace                 | Language         | Side     | Dependency                                                                             | Purpose                                                                       |
| ------------------------- | ---------------- | -------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `/api`                    | JS (legacy)      | Backend  | `packages/api`, `packages/data-schemas`, `packages/data-provider`, `@librechat/agents` | Express server — minimize changes here                                        |
| `/packages/api`           | **TypeScript**   | Backend  | `packages/data-schemas`, `packages/data-provider`                                      | New backend code lives here (TS only, consumed by `/api`)                     |
| `/packages/data-schemas`  | TypeScript       | Backend  | `packages/data-provider`                                                               | Database models/schemas, shareable across backend projects                    |
| `/packages/data-provider` | TypeScript       | Shared   | —                                                                                      | Shared API types, endpoints, data-service — used by both frontend and backend |
| `/client`                 | TypeScript/React | Frontend | `packages/data-provider`, `packages/client`                                            | Frontend SPA                                                                  |
| `/packages/client`        | TypeScript       | Frontend | `packages/data-provider`                                                               | Shared frontend utilities                                                     |

The source code for `@librechat/agents` (major backend dependency, same team) is at `/home/danny/agentus`.

---

## Workspace Boundaries

- **All new backend code must be TypeScript** in `/packages/api`.
- Keep `/api` changes to the absolute minimum (thin JS wrappers calling into `/packages/api`).
- Database-specific shared logic goes in `/packages/data-schemas`.
- Frontend/backend shared API logic (endpoints, types, data-service) goes in `/packages/data-provider`.
- Build data-provider from project root: `npm run build:data-provider`.

---

## Code Style

### Structure and Clarity

- **Never-nesting**: early returns, flat code, minimal indentation. Break complex operations into well-named helpers.
- **Functional first**: pure functions, immutable data, `map`/`filter`/`reduce` over imperative loops. Only reach for OOP when it clearly improves domain modeling or state encapsulation.
- **No dynamic imports** unless absolutely necessary.

### DRY

- Extract repeated logic into utility functions.
- Reusable hooks / higher-order components for UI patterns.
- Parameterized helpers instead of near-duplicate functions.
- Constants for repeated values; configuration objects over duplicated init code.
- Shared validators, centralized error handling, single source of truth for business rules.
- Shared typing system with interfaces/types extending common base definitions.
- Abstraction layers for external API interactions.

### Iteration and Performance

- **Minimize looping** — especially over shared data structures like message arrays, which are iterated frequently throughout the codebase. Every additional pass adds up at scale.
- Consolidate sequential O(n) operations into a single pass whenever possible; never loop over the same collection twice if the work can be combined.
- Choose data structures that reduce the need to iterate (e.g., `Map`/`Set` for lookups instead of `Array.find`/`Array.includes`).
- Avoid unnecessary object creation; consider space-time tradeoffs.
- Prevent memory leaks: careful with closures, dispose resources/event listeners, no circular references.

### Type Safety

- **Never use `any`**. Explicit types for all parameters, return values, and variables.
- **Limit `unknown`** — avoid `unknown`, `Record<string, unknown>`, and `as unknown as T` assertions. A `Record<string, unknown>` almost always signals a missing explicit type definition.
- **Don't duplicate types** — before defining a new type, check whether it already exists in the project (especially `packages/data-provider`). Reuse and extend existing types rather than creating redundant definitions.
- Use union types, generics, and interfaces appropriately.
- All TypeScript and ESLint warnings/errors must be addressed — do not leave unresolved diagnostics.

### Comments and Documentation

- Write self-documenting code; no inline comments narrating what code does.
- JSDoc only for complex/non-obvious logic or intellisense on public APIs.
- Single-line JSDoc for brief docs, multi-line for complex cases.
- Avoid standalone `//` comments unless absolutely necessary.

### Import Order

Imports are organized into three sections:

1. **Package imports** — sorted shortest to longest line length (`react` always first).
2. **`import type` imports** — sorted longest to shortest (package types first, then local types; length resets between sub-groups).
3. **Local/project imports** — sorted longest to shortest.

Multi-line imports count total character length across all lines. Consolidate value imports from the same module. Always use standalone `import type { ... }` — never inline `type` inside value imports.

### JS/TS Loop Preferences

- **Limit looping as much as possible.** Prefer single-pass transformations and avoid re-iterating the same data.
- `for (let i = 0; ...)` for performance-critical or index-dependent operations.
- `for...of` for simple array iteration.
- `for...in` only for object property enumeration.

---

## Frontend Rules (`client/src/**/*`)

### Localization

- All user-facing text must use `useLocalize()`.
- Maintain `en` and `pt-BR` keys together in lockstep — update both `client/src/locales/en/translation.json` and `client/src/locales/pt-BR/translation.json`. The `labschat-i18n-parity` CI gate blocks divergence; translations are done manually (not automated).
- Semantic key prefixes: `com_ui_`, `com_assistants_`, etc.

### Components

- TypeScript for all React components with proper type imports.
- Semantic HTML with ARIA labels (`role`, `aria-label`) for accessibility.
- Group related components in feature directories (e.g., `SidePanel/Memories/`).
- Use index files for clean exports.

### Data Management

- Feature hooks: `client/src/data-provider/[Feature]/queries.ts` → `[Feature]/index.ts` → `client/src/data-provider/index.ts`.
- React Query (`@tanstack/react-query`) for all API interactions; proper query invalidation on mutations.
- QueryKeys and MutationKeys in `packages/data-provider/src/keys.ts`.

### Data-Provider Integration

- Endpoints: `packages/data-provider/src/api-endpoints.ts`
- Data service: `packages/data-provider/src/data-service.ts`
- Types: `packages/data-provider/src/types/queries.ts`
- Use `encodeURIComponent` for dynamic URL parameters.

### Performance

- Prioritize memory and speed efficiency at scale.
- Cursor pagination for large datasets.
- Proper dependency arrays to avoid unnecessary re-renders.
- Leverage React Query caching and background refetching.

---

## Development Commands

| Command                       | Purpose                                                                  |
| ----------------------------- | ------------------------------------------------------------------------ |
| `npm run smart-reinstall`     | Install deps (if lockfile changed) + build via Turborepo                 |
| `npm run reinstall`           | Clean install — wipe `node_modules` and reinstall from scratch           |
| `npm run backend`             | Start the backend server                                                 |
| `npm run backend:dev`         | Start backend with file watching (development)                           |
| `npm run build`               | Build all compiled code via Turborepo (parallel, cached)                 |
| `npm run frontend`            | Build all compiled code sequentially (legacy fallback)                   |
| `npm run frontend:dev`        | Start frontend dev server with HMR (port 3090, requires backend running) |
| `npm run build:data-provider` | Rebuild `packages/data-provider` after changes                           |
| `npm run ci:local`            | The whole `labschat-ci` pipeline in this machine (~4 min)               |
| `npm run ci:release`          | Rehearse the release gate locally (`-- [vX.Y.Z] [--image]`)             |

- Node.js: v20.19.0+ or ^22.12.0 or >= 23.0.0
- Database: MongoDB
- Backend runs on `http://localhost:3080/`; frontend dev server on `http://localhost:3090/`

---

## Operating This Fork

CI minutes are the scarce resource: private repo, free plan, ~2,000 min/month, and 47 runs once burned 40% of it in two days. Everything below exists to spend them once, on purpose.

**Resuming after a break**: the latest session handoff lives in the sibling infra repo — `../labschat-ansible/docs/labschat/handoff-<date>.md` (versioned there; most of it is about this codebase). Read it first: it carries measured facts, open incidents, and the current release sequence. The SEBRAE incident record and the fleet runbooks live in that same `docs/labschat/` directory.

### Local first, CI second

- `scripts/lib/ci-paths.sh` is the ONE definition of which trees light up which CI jobs. The workflow's `changes` job and every local runner read it — what local predicts and what CI runs cannot drift apart.
- `scripts/local-ci.sh` (`npm run ci:local`) mirrors `labschat-ci` job by job: same filters, commands, order and env prep. It says which run CI would make (light or full).
- `scripts/precheck.sh` runs on `pre-push`. Hooks install themselves via the `prepare` script in `package.json` (any `npm install` in a fresh clone wires them); older clones that never reinstall can still set `git config core.hooksPath .husky` once by hand. On tag pushes it also demands a green labschat-ci run (push event) on the tagged SHA — the gate's own rule, at the first line instead of the last.
- `scripts/smoke-config-requires.cjs` is the only sensor for `config/`: those scripts only run with a live Mongo, so no suite covers them — the smoke resolves every literal require instead (dependency-free, workspace-manifest fallback). It runs in the always-on workflow-guard job and in local-ci. Five billing scripts died pointing at the old `api/models/tx` and survived a full version because nothing watched that tree.
- `scripts/upstream-version.cjs` is the only reader of the upstream base an image carries (label `io.labschat.upstream.version`): `appVersion` of upstream's `helm/librechat/Chart.yaml`, cross-checked against `fork-audit/travessia.json` `tag` and, on `homolog-*` builds, against the base in the tag name. **The label never blocks anything** — CI, pre-push, a release or the image build: data problems, and even a reader that crashes, only cost the label, with a warning and the reason in the job summary. The only red is its proof, `scripts/upstream-version.selftest.cjs`, which holds the reader's health — always in the workflow-guard and local-ci, and in precheck when `scripts/upstream-version*` changed. `release-rehearsal.sh` shows, without failing, whether the rehearsed tag would get the label and why not. **When it warns**, the warning names both values. Upstream bumps the Chart's `appVersion` in its own release commit, so a Chart × `tag` mismatch typically means a wrong traversal (the merge brought another base) or a `tag` left behind: check `target` and `preMerge` in `travessia.json` against the commit the merge actually brought in, then fix whichever is wrong, per the merge-upstream PLAYBOOK. A `tag` with a `v`/`librechat-v` prefix is simply written wrong. On a `homolog-*` build, a tag base (`homolog-<base>[-<payload>][-rN]`) that disagrees with the Chart ships the image without the label — the old seed `homolog-0.4.7` lands there on purpose; retag or fix the branch. Any other tag shape only warns. merge-upstream DECISIONS #15.
- `scripts/release-rehearsal.sh` asks everything `labschat-image`'s gate will ask — peeled HEAD, on main, three manifests agreeing, tag naming the tree's version and still free, every push run green on the SHA — before a tag burns. `--image` builds the exact `Dockerfile.multi` target without pushing.

### Releasing

1. Bump the version in **all three manifests** (root, `api`, `client`) **and both lockfiles**. On the integration branch, regenerate the lock from THAT branch's lockfile — regenerating from main's re-resolves the upstream dependency set (axios drifted 1.15.0 → 1.20.0 once and broke the build).
2. Merge; wait for the **push** run on `main` to go green — the gate only trusts push runs.
3. `npm run ci:release -- vX.Y.Z --image` — green means the gate will accept. Without the `--`, npm keeps `--image` as its own flag; the script also reads it from there (`npm_config_image`), but the `--` form is the one that says what it means.
4. Annotated tag `vX.Y.Z` → `labschat-image` gates and publishes to GHCR. Never build by hand; billing-blocked means no release, on purpose.
5. **Push tags one by one** (`git push origin vX.Y.Z`) — never `git push --tags` and never `--follow-tags` from a merge branch. Merges leave upstream base tags (v0.8.x) in the local namespace; a bulk push ships them to origin, where each one triggers `labschat-image` and dies in the gate's version check — noisy at best. The gate only accepts `v<payload-do-fork>` (or `v<payload>-prerelease` on the same tree); an upstream tag can never satisfy it.
6. **Tag only over a green labschat-ci run on that exact SHA** (push event). The v0.4.0 tag was pushed four times against a red CI (02:13–06:26 on 12/09) and the image gate refused all four — no v0.4.0 image exists. The pre-push hook enforces this where husky is wired; the gate remains the last line for everything else. A tag the gate refused (no image published) is **deleted and its version skipped** — re-tagging a version is reserved for a written cause; a live tag with a published image is never moved. **0.4.0 is skipped**; the next release is 0.4.1.

### Pricing

- `pricing/provider-costs.yaml` is the declared cost source: every line carries the provider page URL and the read date. `tx.js`/`tx.ts` are compared against it, never against themselves.
- `expires_at` lines make CI go red on the day a provider's price change lands — that red is the reminder to re-read the catalog and reprice. Treat it as dated work, not flake. When the provider *cancels* the change (DeepSeek reversed the v4-pro retirement on 2026-09-11), remove the `expires_at` from the entry — and from anything proxying it (`is_proxy_for` inherits) — citing the source, so the red doesn't fire on a date that no longer means anything.

### The integration branch

`merge/upstream-<base>` carries the upstream base the lab validates; the pricing/table code there lives as TypeScript twins in `packages/data-schemas/src/methods/`, ported by hand on each `merge(main)` round. `tx.price-parity.spec.ts` freezes a released tag's table and proves the port lost nothing — regenerate the freeze (`scripts/freeze-fork-prices.cjs vX.Y.Z`) with every round, moving import, file and source-string together, or the suite green-measures the old release.

---

## Testing

- Framework: **Jest**, run per-workspace.
- Run tests from their workspace directory: `cd api && npx jest <pattern>`, `cd packages/api && npx jest <pattern>`, etc.
- Frontend tests: `__tests__` directories alongside components; use `test/layout-test-utils` for rendering.
- Cover loading, success, and error states for UI/data flows.

### Philosophy

- **Real logic over mocks.** Exercise actual code paths with real dependencies. Mocking is a last resort.
- **Spies over mocks.** Assert that real functions are called with expected arguments and frequency without replacing underlying logic.
- **MongoDB**: use `mongodb-memory-server` for a real in-memory MongoDB instance. Test actual queries and schema validation, not mocked DB calls.
- **MCP**: use real `@modelcontextprotocol/sdk` exports for servers, transports, and tool definitions. Mirror real scenarios, don't stub SDK internals.
- Only mock what you cannot control: external HTTP APIs, rate-limited services, non-deterministic system calls.
- Heavy mocking is a code smell, not a testing strategy.

---

## Formatting

Fix all formatting lint errors (trailing spaces, tabs, newlines, indentation) using auto-fix when available. All TypeScript/ESLint warnings and errors **must** be resolved.
