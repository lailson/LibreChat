# Merge playbook

Standard git, npm, and jest usage is assumed — this covers only what's **non-standard about this repo**. Each item is tagged **Must** (authoritative — don't deviate without a recorded [DECISIONS.md](DECISIONS.md) entry) or **Prefer** (soft guidance — deviate when it clearly helps). Run the **resolution loop** ([SKILL.md](SKILL.md)) on every conflict.

## Sequencing

- **Must — one `librechat-*` tag at a time, oldest pending first.** Finish one completely (resolve → build → verify → commit) before starting the next. Don't jump straight to the newest tag: smaller conflict batches, and DECISIONS.md accrues rulings between steps.
- **Must (amendment, 12/09/2026) — skip RCs that a later stable has superseded.** "Oldest pending first" exists to keep conflict batches small and let DECISIONS accrue — not to force a stop at an intermediate RC that the stable release already contains. When an RC and its stable are both pending (e.g. 0.8.7-rc1 and 0.8.7), merge the stable directly and record the skip here; resolving the same files twice buys no validation that the stable doesn't. Path for the 0.8.8 climb: **0.8.7 → 0.8.8-rc1 → 0.8.8-rc2** (0.8.7-rc1 skipped, superseded by 0.8.7).
- **Prefer —** pending tags come from the `labschat-mirror-upstream` GHA workflow, which weekly re-tags upstream releases as `librechat-v*` (disjoint from our own `v*` tags). List them and merge the oldest not yet in `HEAD`. Baseline at last audit was `librechat-v0.8.4` (pending: v0.8.5-rc1, v0.8.5, v0.8.6-rc1, v0.8.6, v0.8.7-rc1, v0.8.7) — verify against the tags, this line goes stale. **(2026-09-12: the mirror is broken — PAT lost its `workflow` scope; until repaired, upstream refs come from `git fetch upstream` or the merge parent already in `main`. Repair procedure in labschat-ansible `docs/labschat/handoff-2026-09-12.md`, fact 2.10. → Repaired again 2026-10-10: every scheduled run since 21/09 died at `remote upstream already exists` exit 3 — the self-hosted workspace retains the remote between runs. Fix: idempotent `add||set-url` in 3fcc54b55. Mirror green; `librechat-v0.8.8` (and `-rc4`) re-tagged, tree matches upstream `v0.8.8`.)**
- **Must (12/09/2026) — record the base SHA on every merge.** When the mirror is broken and
  refs come from `git fetch upstream` (or a merge parent already in `main`), the merged ref
  must be recorded BY SHA in the merge commit message and in DECISIONS.md — a re-namespaced tag
  that only the (broken) mirror would reproduce makes the merge unreproducible. Example line:
  `base: librechat-v0.8.7 = upstream v0.8.7 = 9e74cc0e5`.
- **Must (12/10/2026) — bump `UPSTREAM_VERSION` in its own commit, right after the traversal merge, in the same PR.**
  The root file declares the upstream base the tree carries: first non-blank, non-`#` line,
  `X.Y.Z` or `X.Y.Z-rcN`, no `v`. It is the ONLY source of the `io.labschat.upstream.version`
  label, for release and lab images alike — never derived from git, because `git describe`
  cannot see a base the mirror re-namespaced (DECISIONS #15). Not inside the merge commit: the
  merge carries upstream's tree and the conflict resolution, and a fork-only line hidden in it is
  the kind of change a reviewer of a 600-file merge never sees. `labschat-ci`'s workflow-guard
  rejects a missing or malformed file on every PR. Fixing the file alone, outside a traversal,
  is a commit that lights only the light jobs — never tag it; the next release bump touches
  `package.json` and lights the full suite the gate requires (DECISIONS #15).
- **Must (12/09/2026) — a clean merge is not a complete merge.** The 0.8.6 merge deleted fork content (context-window table, Maritaca block, gpt-5.6 sampling guard) with **zero conflicts** — git only reports collisions, not silent losses. After every tag: run the fork-audit of ALL files the fork has customized against the pre-merge state (368 of 635 fork-customized files are touched again by the 0.8.6→0.8.8-rc2 range), not just where git reported conflict. `tokens.sync.spec.ts` (every priced model must have a context window) is the partial sensor that already exists and must run green before the tag.
- **Must (17/09/2026) — the fork-audit Tier B is that audit, and it is back.** `node scripts/fork-audit.cjs --base auto --target <tag> --pre-merge <SHA> --post-merge HEAD --allowlist <file>`, parameters declared in `fork-audit/travessia.json`. Every finding becomes either a fix or an allowlist entry **with a stated reason** — never a silent pass. `--pre-merge` is a SHA, never a branch: a moving ref made the sensor compare the tree with itself (DECISIONS #11). Run `scripts/fork-audit.selftest.cjs` whenever you touch the sensor; the CI runs it before the audit, so a sensor that lost its teeth is red on its own. `--target` takes the SHA the merge actually brought in, **not the mirrored tag** — `librechat-v0.8.8-rc2` points at a re-namespaced commit that is not an ancestor of the post-merge, and the audit refuses it. **The CI job runs `--escopo manifest`, and that is deliberate** — `total` on every PR turns ordinary refactors into "fork loss" forever, because `--post-merge` there is HEAD and drifts. `--escopo total` is a CROSSING step, run by hand with `--post-merge <merge commit>`: the default scope only covers files BOTH sides touched (304 of 616 on 0.8.8), so a file the fork customized and upstream left alone is never checked by the gate. Run it once, read the extra files, then let the CI keep the manifest scope. Measured 18/09: of the 312 files outside the manifest, 4 showed loss and 3 of those were edits of the working branch itself.

## Conflicts

- **Must — re-apply our additive backend fields** onto upstream's rewritten files (CUSTOMIZATION_MAP backend section). Never let our version clobber upstream backend logic.
- **Must — recorded rulings win.** Sidebar **shell** = **take upstream**, then re-apply our brand mount points (DECISIONS #7, which supersedes #2 — don't follow #2). The shell is `Nav/{Nav,NewChat,MobileNav}.tsx` (not `NavToggle.tsx`, see #7), `Nav/{Bookmarks,Favorites}/`, `SidePanel/`, `UnifiedSidebar/`, `hooks/Nav/use{SideNavLinks,UnifiedSidebarLinks}.ts` — **not all of `Nav/`.** `Nav/SettingsTabs/`, `Nav/ExportConversation/`, `Nav/AccountSettings.tsx` and `Nav/Settings.tsx` keep their own rulings; taking upstream there drops the `<CanvasSettings />` mount, and Canvas is identity. **Caveat #8/#9:** the six `UnifiedSidebar` files carry OUR layout contract (two bars, single column, labels, widths) — taking upstream's rewrite there without re-applying the contract produced the 13/09 incident; the crossing only closes with the contract marks visible in the diff and spec + smoke green (see #9). Apply any other DECISIONS entry before falling back to the default bias.
- **Prefer — work by tier** (CUSTOMIZATION_MAP): mechanical → backend-additive → heavy UI collisions. Keep a running note of where you applied the default bias vs. where you asked, and report it at the end.
- **Must — orphans.** When upstream deletes a file and our version survives without callers (no merge conflict), it's an orphan: remove the file, its exports in the shared index, and any store atom only it used. Example: upstream replaced `TogglePanel`/`HeaderNewChat` with `OpenSidebar`; we removed the two components, their index exports, and the `sidePanelOpen` atom.
- **Must — skin vs upstream hardcoded colors.** When upstream hardcodes colors we expose as theme tokens, restore the tokens. Example: `ChatForm` `border-violet-800/60 bg-violet-950/10` → `border-border-chat-temp bg-surface-chat-temp` (identical values; token exists in `style.css`). Check the token exists before restoring.
- **Must — identity components upstream lacks** (e.g. `SaveStatus` in Canvas) get dropped from their call sites by the merge; re-inject them at the same position (import + mount).

## Lockfiles & deps

- **Must — regenerate lockfiles, never hand-merge them.** Dual npm + bun lockfiles; bun ignores nested `package.json` overrides, so root overrides stay authoritative. `dist/` and `junit.xml` are build outputs — never merge.
- **Must — `npm` is authoritative, not bun.** CI runs `npm ci`, and `bun install` resolves newer versions (e.g. @langchain/* jump) that break the TypeScript build and rewrite `node_modules`. To fix a single stale range in `bun.lock`, edit that entry by hand to match `package-lock.json` (source of truth), then `npm install` — do **not** run `bun install`.
- **Prefer — reconcile deps toward upstream** by default; hold back only deps on the pinned set (DECISIONS #3).

## i18n (blocking CI gate)

- **Must — en and pt-BR key sets stay identical.** Auto-union upstream's new keys; translate new keys into pt-BR manually.
- **Must — value conflict on a key we override → stop and ask per key** (DECISIONS #4). Don't auto-keep ours or auto-take upstream.
- **Must — parity is gated by CI `labschat-i18n-parity`;** verify before pushing with `node scripts/i18n-parity.js` (repo root). It is not a jest test. (`Translation.spec.ts` is upstream's en/fr/es sanity test and does not cover pt-BR.)
- **Must — restore the LabsChat i18n rule in `CLAUDE.md` after every merge.** Upstream re-introduces "Only update English keys…" (its locale policy) with each merge; ours is en+pt-BR lockstep, gated by `labschat-i18n-parity`. If the `CLAUDE.md` Localization section carries upstream's line, replace it with ours before committing.

## Build, test, verify

- **Prefer —** `data-provider` has its own build step that must run before the full build. Tests are per-workspace (jest), not from the root.
- **Prefer —** after merging, smoke-check the areas we customize: composer ("+" menu, model pill, send button), Canvas, account menu, new-chat landing.
- **Must —** walk the #7 brand-migration table and verify `BrandLogo` / `TenantBanner` render from their mount points — the sidebar shell is upstream's now, and the mounts are the residual brand risk. Extend the walk to the #9 checklist: both bars open/close independently; new-chat, account menu and tenant banner appear **once**, on the left; labels visible next to icons when expanded; section content opens **below** in the same column; the user name shows in the left footer.
- **Must —** client typecheck is separate from CI: `vite build` transpiles with esbuild (no typecheck), but CLAUDE.md requires zero TS errors. Run `node scripts/tsc-ratchet.cjs` after merging — the frozen baseline lives in `scripts/tsc-baseline-client.txt` (don't trust hardcoded counts here: the baseline was 6, the 0.8.6 merge took it to 172, and 13/09 brought it back to 66). Any NEW signature is merge responsibility.
- **Must — latent upstream errors.** Upstream has latent typecheck errors (its CI doesn't typecheck); port them with "adaptive skin" (minimal type deviation, runtime preserved). Known patterns: zod `z.literal().default()` makes the field **required** in the output type → inferred configs need the explicit `type` discriminator; `tModelSpecPresetSchema` strips `iconURL`/`spec` (upstream test requires it) → use a helper type at call sites and re-attach after parse; ariakit `placement` belongs on `MenuProvider`/`useMenuStore`, not `<Menu.Menu>`; `react-zoom-pan-pinch` — upstream uses the v3 API, pin `^3.7.0` (v4 breaks the build).
- **Must — fork-audit de árvore inteira FECHA a travessia** (Fase 2, desde 13/09): antes de commitar o merge, rodar
  `node scripts/fork-audit.cjs --base <merge-base> --target librechat-v<TAG> --pre-merge <fork antes do merge>
  --post-merge HEAD --manifest-out fork-audit/manifest-<tag>.txt --allowlist fork-audit/allowlist-<tag>.json --report
  fork-audit/report-<tag>.md` — exit 0 obrigatório. Tier A (contratos de `fork-audit/contracts.json`) não tem
  allowlist; perdas de Tier B só com justificativa versionada. A especificação vive em
  `labschat-ansible/docs/labschat/fork-audit-especificacao.md`; as fixtures provam o audit contra os três incidentes
  reais do 0.8.6 (`fork-audit/fixtures/`).
- **Must —** run `node scripts/check-neutered-workflows.js` after merging. Upstream re-introduces un-neutered inherited workflows with each tag; v0.8.5 added `gitnexus-{index,deploy}.yml` (live `push`/`pull_request`/`workflow_run`). Neuter them to `workflow_dispatch` (keep the `inputs:` block) like the other 23 inherited workflows. CI gates this check.

## Lint & format (repo convention)

- **Must — use ox, not eslint/prettier.** We migrated to oxlint/oxfmt (eslint/prettier are slow and memory-hungry); ox is the repo toolchain. Our managed config is `.oxlintrc.json` and `.oxfmtrc.json`; the scripts are `lint:ox` / `format:ox`. Don't run or rely on the upstream `lint` / `format` (eslint/prettier) scripts.
- **Must (merge-specific) — port upstream lint/format config into ours.** Upstream owns `eslint.config.mjs` and `.prettierrc` and changes their rules over time. On each merge, check whether upstream added or changed rules there and port the relevant ones into `.oxlintrc.json` / `.oxfmtrc.json`. Don't adopt upstream's eslint/prettier setup as our linter — keep ox authoritative.

## Commit (repo convention)

- **Must — `type(scope): subject`.** Lowercase, imperative, **scope is mandatory**; body is terse bullets (sacrifice grammar for concision). Use the **`merge`** type for upstream merges, e.g. `merge(upstream): librechat-v0.8.5`.
  - Established **types**: `feat`, `fix`, `refactor`, `chore`, `docs`, `test`, `style`, `ci`, `i18n`, `merge`.
  - Established **scopes** include: `ui`, `canvas`, `deps`, `i18n`, `pt-BR`, `stt`, `config`, `scripts`, `format`, `skill`, `labschat`. Reuse an existing scope before coining a new one.
- **Must — `Co-Authored-By:` trailer for whichever agent did the work** (omit for a fully manual merge). Push/PR only when asked.

## Done when

- All conflicts resolved; full build green; jest green per workspace.
- i18n parity passes (`node scripts/i18n-parity.js`); ox lint/format clean.
- #7 brand mounts verified (`BrandLogo`, `TenantBanner` render from their mounts); signature surfaces smoke-checked (composer, Canvas); nothing upstream eroded our identity.
- `UPSTREAM_VERSION` names the base just merged (`X.Y.Z` or `X.Y.Z-rcN`).
- Merge committed; any new rulings recorded (below).

## After

- **Prefer —** with user OK: update CUSTOMIZATION_MAP if a file's customization changed, append approved general rulings to DECISIONS, and flag any RESTRUCTURE opportunity the merge exposed.
