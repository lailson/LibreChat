# Restructure recommendations

Forward-looking refactors that shrink the **future** conflict surface, so "our skin" stops colliding with upstream's logic. Not required for any single merge — raise the relevant item when a merge exposes the pain it would have prevented. Each is gated by the user before doing.

Ordering: high payoff / low effort first.

## 1. `// labschat:custom` markers (low effort, high payoff)

Wrap every intentional divergence in a greppable paired comment (a `labschat:custom` start/end pair around the block) so a future agent can enumerate our customizations with `git grep labschat:custom` instead of diffing against a tag. Backfill markers opportunistically during merges — when you touch a customized block, mark it.

## 2. Separate skin from structure via theme tokens + CSS layers (high payoff)

Move brand/visual values (fonts: IBM Plex + Instrument Serif; colors; radii; flat-control styles) into CSS custom properties / a dedicated layer, so `style.css` conflicts shrink to a small token file upstream never touches.

- Use `@layer` so upstream rules and our overrides have deterministic precedence instead of textually interleaving.
- Goal: our visual identity lives in `tokens.css` + a `labschat` layer, not scattered through components.

## 3. Brand assets behind config (medium)

Keep logos/brand mark/footer behind `/assets/brand` + a small config object (already partly done — "swappable /assets/brand logos"). Push remaining hardcoded brand strings (footer default, greeting pool) into that config so component bodies match upstream and stop conflicting.

## 4. Wrapper components over forked components (medium/high effort)

For components we fork heavily (composer, ModelSelector), prefer **wrapping** upstream's component and overriding via props/composition rather than editing its body. When upstream rewrites the inner component, our wrapper survives untouched.

- Candidates: `ModelSelector` pill, composer "+" menu, send button.
- Tradeoff: only worth it where upstream churns the file repeatedly **and** our change is structural.
- The **sidebar** is no longer the exception (#7 superseded #2 on 2026-08-08): we now take upstream's structure, so the *wrapper* pattern is no longer needed there. What replaced it is the **mount-point** strategy — brand rendering in additive files we own, hung from a short list of mount points in upstream files. That is deliberately *not* a wrapper: the mount points are edits to upstream files (the residual shared edits), just kept minimal and enumerated (migration table in #7). A wrapper would avoid those edits at the cost of our skin riding on top of upstream's markup; the sidebar chose the mount-point edits instead.

## 5. Isolate i18n overrides (low/medium)

Keep our string overrides in a separate overlay merged at load time, rather than editing upstream's `translation.json` in place. Then upstream's locale changes apply cleanly and our overrides live in one small file per locale. (Verify the parity gate can be taught about the overlay.)

## 6. Keep backend additions in new files (already good — maintain)

The canvas-edit feature is the model: logic in a new file (`prompts/artifacts/editNote.ts`), only a thin consumer edit in upstream code. Keep new backend behavior in `packages/api` (TS) new files; minimize edits to `/api` JS to additive hooks. This already keeps backend merges trivial — preserve the pattern.

---

When you complete a merge, note here (with user OK) any divergence that caused outsized conflict pain and which item above would prevent its recurrence.
