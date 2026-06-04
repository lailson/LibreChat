# Decisions log

Append-only record of **approved, reusable** merge resolutions. The resolution loop checks this file first. Only the user approves entries; only record rulings that **generalize to future merges** (a one-off fix doesn't belong here).

Record **design decisions (macro and micro) and resolution rules — never code.** Git already stores the code; code examples go stale. If an entry is tempted toward a snippet, restate it as the _decision behind_ the snippet.

## Entry template

Each entry: a `### #N · YYYY-MM-DD — <short title>` heading, then fields —

- **Tag(s):** which `librechat-v*` merge it arose in
- **Scope:** file / glob / area / pattern it governs
- **Conflict:** what upstream did vs. what we have (omit for standing policies)
- **Decision:** the ruling to apply (split **macro** / **micro** when both apply)
- **Rationale:** why
- **Reusable rule:** one line a future agent applies without re-asking

---

## Standing policies (authoritative, apply to every merge)

### #1 · 2026-06-02 — Identity is the invariant; default bias = upstream logic, our skin

- **Scope:** all files unless a more specific ruling exists.
- **Decision:** the hard rule is that **LabsChat identity survives** (identity = brand, type system, signature surfaces; canonical list in SKILL Core policy). For everything else, absorb upstream's functional / behavior / a11y / perf / data changes and re-skin to ours. **Upstream UI improvements to non-identity surfaces are welcome** (HITL approves) — rejecting upstream UI is not the default; only protect identity.
- **Rationale:** ride upstream improvements (incl. UI redesigns of non-identity areas) without losing our differentiation.
- **Reusable rule:** Protect identity surfaces; everywhere else take upstream's logic and re-skin, and accept upstream UI redesigns when the HITL approves. Don't blanket-`--ours`.

### #2 · 2026-06-02 — Sidebar: keep ours

- **Scope:** `client/src/components/Nav/**`, `client/src/components/SidePanel/**`, `client/src/hooks/Nav/useSideNavLinks.ts`.
- **Conflict:** upstream redesigned the sidebar (icon-strip layout, PR #12013); we have our own sidebar rework (top + header controls, collapsed-panel open/closed, plain chevrons, star bookmarks, brand mark).
- **Decision:** discard upstream's redesign in this area; keep our layout/structure. Absorb only isolatable non-visual fixes (data hooks, query keys, a11y, new link entries).
- **Rationale:** sidebar layout is LabsChat identity.
- **Reusable rule:** In Nav/SidePanel conflicts, keep ours; cherry-pick only non-layout logic.

### #3 · 2026-06-02 — Shared deps: take upstream except a pinned set

- **Scope:** `package.json` files, lockfiles.
- **Decision:** take upstream's version for shared deps by default (notably `@librechat/agents`); regenerate lockfiles, never hand-merge them. Hold back only deps on the **pinned set** below; add to it (with user OK) whenever we deliberately diverge, with a reason.
- **Pinned set (deliberately held back from upstream):**
  - _(none yet — append as they arise: `<dep>` @ `<version>` — reason)_
- **Rationale:** upstream features assume upstream dep versions; drift breaks the backend. But some deps we may need to control deliberately.
- **Reusable rule:** Default to upstream dep versions; if a dep is on the pinned set, keep our version; regenerate lockfiles.

### #4 · 2026-06-02 — i18n: auto-union key sets, ask per value conflict

- **Scope:** `client/src/locales/en/translation.json`, `client/src/locales/pt-BR/translation.json`.
- **Decision:** **automatically** union the key SETS — add every upstream new key, keep en/pt-BR identical, manually translate new keys into pt-BR. When upstream changes the VALUE of a key we have overridden (e.g. `com_ui_fork` = "Copy to new chat", pt-BR terminology), **do NOT auto-resolve** — surface the conflict and ask the user per key.
- **Rationale:** key-set parity is mechanical (CI `labschat-i18n-parity`), but our wording overrides are deliberate and upstream may have improved its own wording — that tradeoff is the user's call each time.
- **Reusable rule:** Key sets → auto-union + parity. Overridden-key value conflicts → STOP and ask; record recurring choices below.

---

## Recorded rulings

<!-- Append new approved, generalizable rulings below this line. -->

### #5 · 2026-06-02 — "Canvas" is UI-label only; code stays "artifacts"

- **Scope:** all artifact-related code and strings.
- **Decision:** we rebranded the **user-facing label** Artifacts → **Canvas**, but kept every **code identifier** as `artifact(s)`. Maintain this split on every merge:
  - **Code namespace = `artifacts` (upstream's):** component dir `client/src/components/Artifacts/`, `ArtifactCodeEditor`, `artifactsMode`, `artifactsEdited`, `ArtifactModes`, `prompts/artifacts/`, backend routes. **Take upstream; never rename code to "canvas."**
  - **UI strings = "Canvas" (ours):** the _values_ of `com_ui_artifact*` keys (e.g. `com_ui_artifacts` = "Canvas", `com_ui_artifact_click` = "Open Canvas", `com_ui_artifacts_toggle` = "Toggle Canvas") plus our additive `com_ui_canvas_*` keys.
- **Rationale:** keeping the code namespace aligned with upstream keeps artifact-feature merges clean; the rename is purely presentation.
- **Reusable rule:** Don't "fix" the label/identifier mismatch — it's intentional. Artifact-keyed string _value_ conflicts ("Canvas" vs upstream wording) are per-key value conflicts → handle via #4 (ask). Keep `com_ui_canvas_*` keys.

### #6 · 2026-06-02 — Model selection lives in the composer pill, reusing upstream's selector

- **Scope:** `Header.tsx`, `ModelSelector.tsx`, the composer model pill.
- **Decision (macro):** model selection belongs in the **composer pill**, not the header — the composer is a signature identity surface. On merge, don't let upstream re-add its `<ModelSelector>` to the header.
- **Decision (micro):** the pill **reuses** upstream's `ModelSelector` via an added `pill` variant rather than duplicating it. So `ModelSelector.tsx` stays SKIN — keep our variant/pill path, absorb upstream's option/selection logic; never fork it into a parallel copy.
- **Rationale:** reuse over duplication keeps us riding upstream's selector improvements while we own placement and styling.
- **Reusable rule:** Selector out of the header, in the composer pill; preserve the `pill` variant on `ModelSelector`; don't duplicate it.
