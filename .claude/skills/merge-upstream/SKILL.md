---
name: merge-upstream
description: Merge unmerged upstream LibreChat releases (librechat-* tags) into this customized fork while preserving our private UI ("LabsChat") system. Use when merging upstream, pulling a new librechat-* tag, catching up to LibreChat main, resolving merge conflicts against upstream, or when the user mentions upstream merge / version bump / librechat-vX.Y.Z.
---

# merge-upstream

Catch this fork up to upstream LibreChat **one `librechat-*` tag at a time**, keeping our UI system intact. This is a **human-gated, collaborative** procedure: you propose resolutions, the user approves, and reusable rulings get recorded so the next merge is cheaper.

## Core policy

The one hard rule: **LabsChat's identity — our look & feel — survives every merge.** Everything else is the human-in-the-loop's call. Rejecting upstream UI is _not_ the default.

- **Identity is the invariant (authoritative).** Our brand (logos, name, footer), type system (IBM Plex + Instrument Serif), and signature surfaces — **the brand mark in the sidebar** (not its layout — see #7), composer ("+" menu, model pill, send button), Canvas — keep our design through any merge. Don't let an upstream change erode them.
- **Upstream UI improvements are welcome — HITL decides.** Where upstream redesigns or improves a surface that _isn't_ part of our identity (e.g. a reworked prompts edit page, settings sub-pages, agent builder), take it; the user approves. Only protect what's identity — don't reflexively keep ours elsewhere.
- **Default bias for the rest — "upstream logic, our skin":** absorb upstream's functional / behavior / a11y / perf / data changes; re-apply our styling on top. Treat our UI commits as a replayable patch set, not a 3-way merge to "win."
- **Sidebar shell = take upstream's, remount our brand.** Upstream's redesign (icon-strip → `UnifiedSidebar/`, PR #12013) is **accepted**: in sidebar-**shell** conflicts, take upstream. The shell is the nav chrome — `Nav/{Nav,NewChat,MobileNav}.tsx` (not `NavToggle.tsx`, see #7), `Nav/{Bookmarks,Favorites}/`, `SidePanel/`, `UnifiedSidebar/` and their hooks — **not everything under `Nav/`**: the settings modal, export dialog and account menu live there too and keep their own rulings. Our brand lives in additive files of our own, hung from a short enumerated list of mount points that must be re-applied and visually verified every merge. See [DECISIONS.md](DECISIONS.md) **#7** (which supersedes #2) for the exact scope, the mount-point list, and why no `merge=theirs` driver guards it.
- **Backend:** our changes are tiny and additive. Re-apply them onto upstream's rewritten files; never let our version clobber upstream backend logic.

## Resolution loop (run for every conflict)

1. **Check [DECISIONS.md](DECISIONS.md)** for an approved ruling on this file/pattern → apply it verbatim.
2. **Check [CUSTOMIZATION_MAP.md](CUSTOMIZATION_MAP.md)** for the file's tier + any area override (e.g. Canvas label vs code namespace, #5). Its sidebar/Nav section is marked superseded by #7 and its rows await rewriting after the 0.8.5-rc1 merge; where the two disagree, DECISIONS wins. Note #7 covers the sidebar **shell** only — the map's rulings for `Nav/SettingsTabs/**`, `Nav/ExportConversation/**`, `Nav/AccountSettings.tsx` and `Nav/Settings.tsx` are still live.
3. **Else apply the default bias** (upstream logic, our skin).
4. **If novel or ambiguous → STOP.** Present the conflict + 2–3 options to the user, get a decision, then **offer to record it** in DECISIONS.md (only if it generalizes to future merges).

Never guess on a novel UI collision. The whole point of this skill is to accumulate decisions over time, not to resolve unilaterally.

## Gating contract

- You **propose**, the user **approves**, approved-and-general rulings get **recorded**.
- Do not append to DECISIONS.md or edit CUSTOMIZATION_MAP.md without the user's explicit OK.
- Surface the i18n parity status and build/test results before declaring a merge done.

## Workflow

1. Run the merge process → [PLAYBOOK.md](PLAYBOOK.md) (tag selection, sequence, lockfiles, conflict pass, i18n gate, build/verify, commit). Right after the traversal merge, a separate commit in the same PR sets `UPSTREAM_VERSION` to the merged base — it labels every image (DECISIONS #15).
2. For each conflict, run the resolution loop above against [CUSTOMIZATION_MAP.md](CUSTOMIZATION_MAP.md).
3. After the merge, raise any [RESTRUCTURE.md](RESTRUCTURE.md) opportunities that would have made _this_ merge easier.

## Reference files

- [PLAYBOOK.md](PLAYBOOK.md) — non-standard merge rules, tagged Must / Prefer.
- [CUSTOMIZATION_MAP.md](CUSTOMIZATION_MAP.md) — living per-file inventory, tiered by conflict risk.
- [DECISIONS.md](DECISIONS.md) — append-only log of approved design decisions (macro & micro) and resolution rules. No code — git stores that.
- [RESTRUCTURE.md](RESTRUCTURE.md) — refactors that shrink the future conflict surface.
