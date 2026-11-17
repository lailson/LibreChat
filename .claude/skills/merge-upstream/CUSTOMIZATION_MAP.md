# Customization map

Living inventory of files we (LabsChat) customize, tiered by **conflict risk** when merging upstream. Consult before resolving any conflict. Churn columns = lines changed `main..HEAD` (ours) vs `librechat-v0.8.4..v0.8.6` (upstream) at last audit (2026-06-02); they indicate collision pressure, not exact future conflicts. Resolution blurbs were **verified against the actual `main..HEAD` diff** on that date (not derived from commit messages) — re-verify if HEAD moves.

**Maintenance:** update this file (with user OK) whenever our customizations move, grow, or a new file becomes customized. When a tier-1/2 file is cleanly resolved with a generalizable rule, record the rule in [DECISIONS.md](DECISIONS.md) and point to it here.

Default resolution legend:

- **KEEP OURS** — discard upstream's change in this area; re-apply ours.
- **SKIN** — take upstream logic, re-apply our styling/structure (the default bias).
- **ADDITIVE** — re-insert our small additions into upstream's new shape.
- **REGEN** — don't merge; regenerate/rebuild.

> **Naming note (DECISIONS #5):** UI label is **Canvas**, but all code identifiers stay **`artifacts`** (dir `Artifacts/`, `artifactsMode`, `artifactsEdited`, `prompts/artifacts/`). Take upstream's `artifacts` code; never rename to "canvas." Only the _string values_ of `com_ui_artifact*` keys are ours ("Canvas").

---

## Tier 0 — mechanical (REGEN)

| File                        | Ours  | Up    | Note                                           |
| --------------------------- | ----- | ----- | ---------------------------------------------- |
| `package-lock.json`         | 91565 | 38899 | Regenerate after deps reconciled               |
| `bun.lock`                  | 357   | 12    | Regenerate; root overrides authoritative       |
| `package.json`              | 387   | 45    | Mostly oxfmt; reconcile dep/version lines only |
| `client/package.json`       | 2     | 18    | Reconcile deps, take upstream versions         |
| `api/package.json`          | 2     | 45    | Reconcile deps                                 |
| `packages/api/package.json` | 2     | 55    | Reconcile deps                                 |

---

## Tier 1 — head-on collisions (both sides heavy)

### Sidebar / Nav — ~~**KEEP OURS** (identity)~~ **SUPERSEDED by DECISIONS #7 (2026-08-08), #8 (2026-08-30) e #9 (2026-09-11)**

> **Do not apply this section as written.** #7 tomou a *estrutura* do upstream
> (o `UnifiedSidebar/` é dele, a marca cavalga por cima); #8 devolveu a barra de
> ferramentas à direita; #9 travou o formato interno (coluna única, seções
> expandem para baixo, rótulos visíveis). As rows abaixo são históricas:
> `Nav/Nav.tsx`, `Nav/MobileNav.tsx` e `SidePanel/SidePanel.tsx` são deletados
> pelo upstream desde a v0.8.5.

**O que vigora nos seis arquivos da #8/#9** — estrutura upstream, contrato de
layout NOSSO, verificado por spec (12 asserções) e browser-smoke (geometria):

| File                                                     | Resolution                                                                                                                                    |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `client/src/components/UnifiedSidebar/ExpandedPanel.tsx` | **CONTRATO #9** — o merge 0.8.6 substituiu este arquivo pelo upstream e custou o incidente de 13/09 (barras gigantes, conteúdo a 0px). Ver #9. A loja de agentes abaixo do novo-chat é do upstream (#15057) e a travessia 0.8.8 a perdeu aqui: ao manter o nosso arquivo, reabsorva as linhas novas do upstream. |
| `client/src/components/UnifiedSidebar/Sidebar.tsx`       | coluna única + alça de resize espelhada (#8/#9)                                                                                               |
| `client/src/components/UnifiedSidebar/UnifiedSidebar.tsx` | `side`, átomos próprios, piso 260/padrão 360 por lado (#9, recalibrado 13/09)                                                                 |
| `client/src/components/UnifiedSidebar/BrandLogo.tsx`     | marca no rail colapsado (hover) — #7                                                                                                          |
| `client/src/components/UnifiedSidebar/TenantBanner.tsx`  | banner do tenant, só à esquerda (#8)                                                                                                          |
| `client/src/hooks/Nav/useUnifiedSidebarLinks.ts`         | filtro por lado (#8)                                                                                                                          |
| `client/src/components/Nav/AgentMarketplaceButton.tsx`   | ADDITIVE — prop `showLabel` (rótulo visível com a barra aberta, #9); o gate `useShowMarketplace()` é do upstream                               |

Rows históricas pré-0.8.5:

| File                                                               | Ours | Up  | Resolution                                                                                                                                |
| ------------------------------------------------------------------ | ---- | --- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `client/src/components/SidePanel/SidePanelGroup.tsx`               | 238  | 192 | SUPERSEDED (#7) — was: KEEP OURS                                                                                                                                 |
| `client/src/components/SidePanel/SidePanel.tsx`                    | 126  | 194 | SUPERSEDED (#7) — was: KEEP OURS                                                                                                                                 |
| `client/src/components/SidePanel/Nav.tsx`                          | 47   | 119 | SUPERSEDED (#7) — was: KEEP OURS                                                                                                                                 |
| `client/src/components/Nav/Nav.tsx`                                | 24   | 307 | SUPERSEDED (#7) — was: KEEP OURS — our `headerButtons` controls (the `sidePanelOpen` atom lives in `store/settings.ts`; its readers are `TogglePanel` and `SidePanelGroup`, not Header — see `Header.tsx` and `store/settings.ts` rows)                            |
| `client/src/components/Nav/NewChat.tsx`                            | 39   | 128 | SUPERSEDED (#7) — was: KEEP OURS — brand mark via `FAVICON_96`/`logoPath`, `nav-brand-link`                                                                      |
| `client/src/hooks/Nav/useSideNavLinks.ts`                          | 25   | 121 | SUPERSEDED (#7) — was: KEEP OURS — our lucide icon set (Box/Library/Contact/File); dropped the `hidePanel` param + hide-panel link; absorb new link entries only |
| `client/src/components/Nav/Favorites/FavoritesList.tsx`            | 4    | 107 | SUPERSEDED (#7) — was: KEEP OURS — icon swap `LayoutGrid`→`Boxes` (NOT a star; star icon is in BookmarkNav)                                                      |
| `client/src/components/Nav/Favorites/tests/FavoritesList.spec.tsx` | 10   | 143 | SUPERSEDED (#7) — component is upstream's now, so the tests are too                                                                                                              |

### Other tier-1

| File                                                           | Ours | Up  | Resolution                                                                                                       |
| -------------------------------------------------------------- | ---- | --- | ---------------------------------------------------------------------------------------------------------------- |
| `client/src/components/Chat/Menus/Endpoints/ModelSelector.tsx` | 122  | 6   | SKIN — keep our `pill` variant; absorb upstream selection logic (DECISIONS #6). Don't fork into a parallel copy  |
| `client/src/locales/en/translation.json`                       | 91   | 284 | Auto-union key sets; value conflicts on overridden keys → ask (DECISIONS #4); parity gate                        |
| `client/src/locales/pt-BR/translation.json`                    | 225  | 26  | Auto-union + manual pt-BR for new keys; value conflicts → ask (DECISIONS #4); parity gate                        |
| `client/src/components/Agents/Marketplace.tsx`                 | 78   | 370 | SKIN — keep our header-aligned-with-chat-header; absorb upstream marketplace logic. **Revised by #7** — `useOutletContext` no longer carries `navVisible`/`setNavVisible` and `SidePanelGroup` no longer takes `defaultLayout`: strip both props (DECISIONS #7 boundary table)      |
| `client/src/style.css`                                         | 240  | 1728 | SKIN — keep our type system (IBM Plex + Instrument Serif), brand theme, flat controls; absorb new upstream rules; new color tokens per DECISIONS #16 (dark `chart-widget-*` follow their siblings). Churn re-measured 2026-10-13: ours = `librechat-v0.8.8..HEAD`, up = `librechat-v0.8.7..v0.8.8` |

---

## Tier 2 — our customization vs upstream tweaks (SKIN unless noted)

| File                                                        | Ours | Up  | Note                                                                                                                                                                  |
| ----------------------------------------------------------- | ---- | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `client/src/components/Artifacts/ArtifactCodeEditor.tsx`    | 4    | 154 | KEEP OURS logic — adds `setJustSaved` (save tracking); part of the canvas-edit feature, pairs with `artifactsEdited`. Mostly upstream otherwise → SKIN                |
| `client/src/components/Chat/Input/ChatForm.tsx`             | 16   | 204 | Keep composer layout — `ModelPill` import + `rounded-3xl`→`rounded-xl` restyle                                                                                        |
| `client/src/components/Chat/Input/ToolsDropdown.tsx`        | 38   | 175 | Keep `store.artifactsMode` toggle + icon swap (Bolt); note upstream "Run Code" rename (#13071). (Unified "+" menu itself = new `AddMenu.tsx`, no conflict)            |
| `client/src/components/Chat/Input/Files/AttachFileMenu.tsx` | 2    | 96  | SKIN                                                                                                                                                                  |
| `client/src/components/Artifacts/Artifacts.tsx`             | 5    | 96  | KEEP OURS logic — `SaveStatus` indicator (replaces RefreshCw spinner); part of canvas-edit feature, not just rebrand                                                  |
| `client/src/components/Chat/Presentation.tsx`               | 12   | 56  | SKIN. **Revised by #7** — stop passing `defaultLayout` to `SidePanelGroup` (upstream derives it via `useDefaultLayout`)                                              |
| `client/src/components/Chat/Header.tsx`                     | 31   | 30  | Keep our header control-panel toggle + alignment; we removed `<ModelSelector>` from the header (moved to composer pill) — don't let upstream re-add it (DECISIONS #6). **Revised by #7** — the header's `navVisible`/`setNavVisible` context dies with the shell: repoint at `store.sidebarExpanded`; strip the prop — the `sidePanelOpen` atom loses its only in-scope reader once the shell dies (see `store/settings.ts` row) |
| `client/src/components/Nav/AccountSettings.tsx`             | 23   | 34  | Keep theme toggle in account menu; no hover ring                                                                                                                      |
| `client/src/components/Chat/Menus/HeaderNewChat.tsx`        | 2    | 42  | SKIN                                                                                                                                                                  |
| `client/src/components/Conversations/Conversations.tsx`     | 7    | 31  | SKIN; de-emphasized date headers ours                                                                                                                                 |
| `client/src/components/Chat/Menus/OpenSidebar.tsx`          | 17   | 23  | **Revised by #7** — port only the brand image + chevron onto upstream's signature; keeping our required `setNavVisible` prop fails to compile at upstream's propless call sites (`Prompts/forms/PromptForm.tsx`, `Prompts/forms/CreatePromptForm.tsx`, `Chat/Header.tsx` `md:hidden`, `Agents/Marketplace.tsx`); our own two call sites (Header, Marketplace) must strip the prop too — DECISIONS #7 OpenSidebar note                                                                                                                  |
| `client/src/components/Nav/Settings.tsx`                    | 4    | 27  | Keep widened settings modal                                                                                                                                           |
| `client/src/components/Nav/SettingsTabs/Chat/Chat.tsx`      | 2    | 26  | SKIN                                                                                                                                                                  |
| `client/src/components/Chat/Input/Files/AttachFile.tsx`     | 6    | 25  | SKIN                                                                                                                                                                  |
| `client/src/common/types.ts`                                | 2    | 43  | ADDITIVE — keep our type fields                                                                                                                                       |
| `client/src/utils/index.ts`                                 | 1    | 38  | ADDITIVE                                                                                                                                                              |
| `client/src/store/settings.ts`                              | 5    | 10  | **Revised by #7** — `sidePanelOpen` survives the merge but its in-scope reader does not; repoint `TogglePanel` at upstream's `sidebarExpanded` or drop it, or the header toggle silently stops working                                                                                                                    |

---

## Tier 3 — ours dominate (KEEP OURS, re-apply atop small upstream tweaks)

> Exception: rows annotated **Revised by #7** are take-upstream (sidebar shell) — e.g. `BookmarkNav.tsx` below, whose #7 ruling reverses the tier default.

| File                                                          | Ours | Up  | Note                                                                                                                                                     |
| ------------------------------------------------------------- | ---- | --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `client/src/components/Chat/Input/Artifacts.tsx`              | 170  | 7   | Canvas/artifacts composer toggle — icon `WandSparkles`→`ToolCase`, simplified (dropped Ariakit/ArtifactModes)                                            |
| `client/src/components/Chat/ExportAndShareMenu.tsx`           | 82   | 4   | Our focus-grab fix (`focusLoop`, `focusable="false"`) + actions menu                                                                                     |
| `client/src/components/Nav/ExportConversation/ExportModal.tsx` | 12   | 0   | KEEP OURS — focus-grab fix (`wasOpen` ref); carved out of #7 (export dialog, not sidebar shell — see DECISIONS #7 scope) |
| `client/src/components/Chat/Messages/Content/EditMessage.tsx` | 56   | 8   | Streamlined edit — dropped `saveButtonRef`/`useMessagesConversation`                                                                                     |
| `client/src/hooks/Input/useTextarea.ts`                       | 25   | 3   | KEEP OURS                                                                                                                                                |
| `client/src/components/Nav/Bookmarks/BookmarkNav.tsx`         | 16   | 4   | **Revised by #7** — `Nav/Bookmarks/**` is take-upstream now, and upstream still renders this component (lazily, from `UnifiedSidebar/ConversationsSection.tsx`), so taking theirs reverts the icons and drops our `listStyle` prop. Was: star icons — `Bookmark*Icon`→`Star*Icon` (@radix-ui)                                                                                                     |
| `client/src/components/Chat/Input/BadgeRow.tsx`               | 15   | 2   | KEEP OURS — swapped `ToolsDropdown`→`AddMenu` (unified "+" menu) + conversation/disableInputs props; note upstream "Hide Model Spec Badge Rows" (#13124) |
| `client/src/components/Chat/Menus/BookmarkMenu.tsx`           | 12   | 11  | KEEP OURS                                                                                                                                                |
| `client/src/components/Chat/TemporaryChat.tsx`                | 11   | 4   | KEEP OURS                                                                                                                                                |
| `packages/client/src/svgs/NewChatIcon.tsx`                    | 21   | 5   | Icon swap to lucide `MessageSquare` (was inline svg)                                                                                                     |
| `client/src/components/Chat/Input/AudioRecorder.tsx`          | 2    | 12  | SKIN — control-size align `size-9`→`size-8` (32px). (STT-toast localization is elsewhere)                                                                |
| `client/src/components/Chat/Footer.tsx`                       | 4    | 12  | Keep LabsChat footer default                                                                                                                             |
| `client/src/components/Chat/AddMultiConvo.tsx`                | 2    | 4   | KEEP OURS                                                                                                                                                |
| `client/src/components/Chat/Menus/PresetsMenu.tsx`            | 3    | 4   | KEEP OURS                                                                                                                                                |
| `client/src/components/Chat/Menus/index.ts`                   | 1    | 1   | trivial                                                                                                                                                  |

---

## Backend — small & additive (ADDITIVE; never clobber upstream logic)

Our backend footprint is tiny. The canvas-edit feature is mostly in a **new, non-conflicting** file; only the consumer collides.

The pricing tables are the exception: `api/models/tx.js` carries **fork-curated rates** taken from each provider's published pricing page, and they feed the Transaction ledger that backs per-user billing. Union our entries into upstream's table — never take upstream's table wholesale, and never "round" a rate that looks odd; a wrong number here bills the client wrong. Per-tenant overrides live in the gitignored `librechat*.yaml`, never in this table. `config/*cost*` and `config/*pricing*` scripts read the same table.

| File                                             | Ours | Up  | Resolution                                                                                                                                                                                                             |
| ------------------------------------------------ | ---- | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/api/src/app/permissions.ts` (+ `permissions.spec.ts`, `permissions.boot.spec.ts`) | fork | — | **KEEP OURS: não reintroduzir a correção do default Zod de USER MCP_SERVERS.CREATE (#458)** — a suposta correção única regravava `false` a cada boot sem `interface.mcpServers.create` explícito. Preservar o valor persistido do operador; novos papéis USER continuam com `CREATE: false`, YAML explícito continua soberano e o backfill de `CONFIGURE_OBO` permanece. Após resolver, rodar as suites focais `permissions` em `packages/api`, incluindo os boots repetidos com MongoDB real. |
| `packages/api/src/prompts/artifacts/editNote.ts` | new  | —   | New file, no conflict. Defines `ARTIFACT_USER_EDIT_NOTE`                                                                                                                                                               |
| `api/server/controllers/agents/client.js`        | 13   | 529 | ADDITIVE — re-insert the `message.artifactsEdited` note-append block (uses `ARTIFACT_USER_EDIT_NOTE` from `@librechat/api`) into upstream's rewritten formatMessage path                                               |
| `api/server/controllers/agents/client.test.js`   | 91   | 632 | Re-apply our test cases atop upstream's                                                                                                                                                                                |
| `api/server/routes/convos.js`                    | 4    | 50  | ADDITIVE — keep `newTitle` in fork-route destructure + pass-through                                                                                                                                                    |
| `api/server/routes/messages.js`                  | 1    | 106 | ADDITIVE — keep `artifactsEdited: true` on the edit path                                                                                                                                                               |
| `packages/data-provider/src/schemas.ts`          | 1    | 152 | ADDITIVE — `artifactsEdited` on `tMessageSchema`                                                                                                                                                                       |
| `packages/data-provider/src/types.ts`            | 1    | 86  | ADDITIVE — `newTitle` on `TForkConvoRequest`                                                                                                                                                                           |
| `packages/data-schemas/src/schema/message.ts`    | 4    | 37  | ADDITIVE — `artifactsEdited` field                                                                                                                                                                                     |
| `packages/data-schemas/src/types/message.ts`     | 1    | 19  | ADDITIVE — `artifactsEdited?: boolean` on `IMessage`                                                                                                                                                                   |
| `librechat.example.yaml`                         | 45   | 160 | SKIN — keep our documented examples (e.g. xAI Grok reasoning); absorb new upstream config                                                                                                                              |
| `api/models/tx.js` (+ `tx.spec.js`)              | 45   | del | ADDITIVE — fork-curated pricing (`tokenValues`, `cacheTokenValues`, `premiumTokenValues`). **v0.8.5 DELETES both files → `packages/data-schemas/src/methods/tx.{ts,spec.ts}`; the next merge is a PORT, not ADDITIVE** |
| `packages/api/src/utils/tokens.ts`               | 30   | 24  | ADDITIVE — `openAIModels` / `anthropicModels` / `modelMaxOutputs`. Lockstep with `tx.js`: the pricing spec asserts a context window exists for every priced model                                                      |
| `packages/data-schemas/src/{schema,models,methods,types}/adminBalanceOperation.ts` (+ `methods/adminBalanceOperation.spec.ts`) | new | — | New files, no conflict. Admin balance adjustments (0.6.17): see `docs/admin-balance-operation-design.md`. **Markers in `balance.adminOps` must never be removed** (no pruning, no archive script): that reopens double application |
| `packages/api/src/admin/balanceAdjustments.{ts,spec.ts}`, `api/server/routes/admin/balanceAdjustments.js` (+ `__tests__/balanceAdjustments.spec.js`) | new | — | New files, no conflict. `/api/admin/balance-adjustments` handler and router |
| `packages/data-schemas/src/schema/balance.ts` | 3 | — | **UNION, never take-theirs** — keep our `adminOps` field (`select: false`, plus its import) next to upstream's reservation fields (`reservedCredits`, `reservations[]`, `pendingRefill` on 0.8.8). Dropping `adminOps` reopens double application of admin adjustments. Debits use `tokenCredits − reservedCredits` (`decisionWrite` pins the room for the debit, like `reserveBalance`; done on the 0.7.x rebase, 13/10). The prune of expired reservations before a debit (`pruneExpiredReservations`) calls the same `removeReservations` as the chat (`methods/reservations.ts`, see the `methods/transaction.ts` row), and the `rc` domain (`RESERVED_IN_DOMAIN`, `reservedAmount`) assumes upstream leaves the field absent rather than `null`. If upstream renames or drops `reservedCredits`, changes the reservation shape (`id`, `amount`, `expiresAt`) or starts writing `null`, update `hasRoomForDebit`/`roomForDebit`, `pruneExpiredReservations` and the domain in `methods/adminBalanceOperation.ts` in the same merge. After resolving, run `cd packages/data-schemas && npx jest adminBalanceOperation documentdb` on the merge tree |
| `packages/data-schemas/src/methods/transaction.ts` (+ new `methods/reservations.ts`, + `methods/transaction.spec.ts`) | 20 | — | **KEEP OURS in `removeReservations`** (follow-up of #111) — upstream's body (one bulk `$pull` + `$inc: -amount`) moved to `methods/reservations.ts`. It keeps that bulk, guarded so the `$inc` never takes `reservedCredits` below 0, and on a miss sends a compare-and-set that pulls the reservation and sets 0 while the counter is missing or below the amount (no pipeline: DocumentDB). Upstream's `$inc` takes the counter negative when it drifted from the reservations, and the chat then admits against the negative counter as extra room. If upstream changes `removeReservations`, port the change into `methods/reservations.ts` and keep the delegation. In the spec, keep the describe "reservedCredits out of sync with the reservations" inside "Balance Reservations". After resolving, run `cd packages/data-schemas && npx jest transaction adminBalanceOperation documentdb` |
| `packages/data-schemas/src/types/balance.ts` | 2 | — | UNION — `adminOps?: IAdminBalanceOpMarker[]` on `IBalance`, beside upstream's reservation types |
| `packages/data-schemas/src/{schema,models,methods,types}/index.ts` | 1–7 | — | ADDITIVE — registration lines for `AdminBalanceOperation` (schema export, model, methods spread + `AllMethods`, types export) |
| `packages/data-schemas/src/admin/capabilities.ts` | 9 | — | ADDITIVE — `READ_BALANCES`/`MANAGE_BALANCES`, the manage→read implication and the `users` category entries |
| `packages/data-schemas/src/types/admin.ts` | 6 | — | ADDITIVE — `balance` in `AUDIT_CATEGORIES`, `balance.adjusted` in `AUDIT_ACTIONS` and `AUDIT_ACTION_CATEGORY`, and `unknown` in `AUDIT_OUTCOMES` (void adjustments). Union with upstream's new values; never drop ours |
| `packages/data-schemas/src/methods/auditLog.ts` | 30 | — | **UNION, never take-theirs** — the `idempotencyKey` lookup inside the append loop (after reading the chain tail, scoped by `action`) and `isSeqConflict` (retry only an E11000 on `seq`, by `keyPattern`). Dropping them makes the balance audit at-least-once instead of exactly-once (design I3); `adminBalanceOperation.spec` "two concurrent sweepers write exactly one entry" is the sensor |
| `packages/data-schemas/src/types/auditLog.ts`, `packages/data-schemas/src/schema/auditLog.ts` | 8 | — | ADDITIVE — `idempotencyKey?` on `RecordAuditEntryInput`, and the partial index `{chainKey, action, 'metadata.idempotencyKey'}` |
| `packages/api/src/admin/balanceAdjustmentsSweep.ts` (+ spec) | new | — | New file. The admin balance sweeper, started from `api/server/index.js` right after `startExpiredFileSweep` (3 lines there: import, models import, call) |
| `config/close-stuck-balance-operation.js` | new | — | Fork operator script (manual closing of a stuck balance operation); uses `planManualDecision` and `MARKER_CAP`, exported from `packages/data-schemas/src/{methods/index,index}.ts` (ADDITIVE export lines) |
| `packages/data-schemas/src/schema/transaction.ts` | 3 | — | ADDITIVE — doc comment: route adjustments use `context: 'admin-adjustment'` and may be negative; `add-balance` keeps `admin` |
| `packages/api/src/admin/index.ts`, `api/server/routes/index.js`, `api/server/index.js` | 1–2 | — | ADDITIVE — export, route registration, and the `app.use('/api/admin/balance-adjustments', …)` mount right after `adminAuditLog` |
| `config/generate-cost-report.js` | fork | — | Fork script. Splits route adjustments (`context: 'admin-adjustment'`) from "Credits added", by sign; `add-balance` (`admin`) stays in "Credits added" |
