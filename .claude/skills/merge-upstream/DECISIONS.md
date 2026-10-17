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

**Supersession is the one exception to append-only.** When a new entry overturns an old one, the
old entry is edited **in place**: mark `SUPERSEDED by #N` in its heading, add a short "do not apply"
note, and strike through its Decision / Rationale / Reusable rule. Someone landing on the old entry
in isolation has to see it's dead — a superseded ruling left looking live is worse than no ruling.
Everything else stays append-only.

---

## Standing policies (authoritative, apply to every merge)

### #1 · 2026-06-02 — Identity is the invariant; default bias = upstream logic, our skin

- **Scope:** all files unless a more specific ruling exists.
- **Decision:** the hard rule is that **LabsChat identity survives** (identity = brand, type system, signature surfaces; canonical list in SKILL Core policy). For everything else, absorb upstream's functional / behavior / a11y / perf / data changes and re-skin to ours. **Upstream UI improvements to non-identity surfaces are welcome** (HITL approves) — rejecting upstream UI is not the default; only protect identity.
- **Rationale:** ride upstream improvements (incl. UI redesigns of non-identity areas) without losing our differentiation.
- **Reusable rule:** Protect identity surfaces; everywhere else take upstream's logic and re-skin, and accept upstream UI redesigns when the HITL approves. Don't blanket-`--ours`.

### #2 · 2026-06-02 — Sidebar: keep ours — **SUPERSEDED by #7 (2026-08-08)**

> **Do not apply this entry.** It was replaced on 2026-08-08: we now adopt upstream's
> sidebar and reinject the brand on top. Kept here for the record only — the reasoning
> below is what #7 overturned. Go to #7.

- **Scope:** `client/src/components/Nav/**`, `client/src/components/SidePanel/**`, `client/src/hooks/Nav/useSideNavLinks.ts`.
- **Conflict:** upstream redesigned the sidebar (icon-strip layout, PR #12013); we have our own sidebar rework (top + header controls, collapsed-panel open/closed, plain chevrons, star bookmarks, brand mark).
- **Decision:** ~~discard upstream's redesign in this area; keep our layout/structure. Absorb only isolatable non-visual fixes (data hooks, query keys, a11y, new link entries).~~
- **Rationale:** ~~sidebar layout is LabsChat identity.~~
- **Reusable rule:** ~~In Nav/SidePanel conflicts, keep ours; cherry-pick only non-layout logic.~~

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

### #7 · 2026-08-08 — Sidebar: adopt upstream's structure, brand rides on top

**Supersedes #2.**

- **Tag(s):** arose in `librechat-v0.8.5-rc1`.
- **Scope — the sidebar shell only:** `client/src/components/Nav/{Nav,NewChat,MobileNav}.tsx` (not `NavToggle.tsx` — we deleted it deliberately and upstream has since orphaned it; listing it would resurrect dead code), `Nav/Bookmarks/**`, `Nav/Favorites/**`, `client/src/components/SidePanel/**`, `client/src/components/UnifiedSidebar/**`, `client/src/hooks/Nav/{useSideNavLinks,useUnifiedSidebarLinks}.ts`.
- **Explicitly NOT in scope**, even though they live under `Nav/`: `Nav/SettingsTabs/**`, `Nav/ExportConversation/**`, `Nav/AccountSettings.tsx`, `Nav/Settings.tsx`. These are the settings modal and export dialog, not the sidebar; they keep their own rulings in CUSTOMIZATION_MAP. Taking upstream there would drop the `<CanvasSettings />` mount in `Nav/SettingsTabs/Chat/Chat.tsx` — and Canvas is a named identity surface (SKILL core policy).
- **Conflict:** upstream's redesign (PR #12013) replaces `Nav/Nav.tsx` and `SidePanel/SidePanel.tsx` with the `UnifiedSidebar/` tree — an icon strip plus an expandable panel, with the tool surfaces (agents, prompts, files, favorites) moving from the right-hand panel to the left.
- **Decision (macro):** take upstream's sidebar structure. In conflicts inside the scope above, accept upstream's version; where upstream deleted a file, delete it. Our brand is reinjected on top rather than defended as layout.
- **Decision (micro) — where the brand is allowed to live *after* the migration:** brand rendering moves out of upstream-owned files into **additive files of our own**, mounted from upstream files by small, enumerated edits. Never restructure an upstream sidebar file; only mount into it. The migration itself has not happened yet — see the table below for what must move where, and treat those target files as **to be created during the 0.8.5-rc1 merge**, not as existing.
- **Exemption from the macro rule — our additive files:** files we created that upstream never had are **not** governed by take-theirs. Keep them. As of 2026-08-08 the sidebar shell contains none — every ours-only file nearby sits in the carve-outs above, listed here because the take-theirs habit reaches for them anyway. The rule matters going forward: `BrandLogo.tsx` and `TenantBanner.tsx` land *inside* `UnifiedSidebar/` during this merge, and from then on the exemption has real work to do.
  - **Distinguishing "ours" from "upstream deleted it" needs two tags, not one.** Absence from the target tag alone proves nothing: a file upstream *deleted* is also absent there. Compare against the **previous** upstream tag too — present in the previous tag and absent in the target means upstream deleted it (drop it); absent in **both** means it is ours (keep it). `git log --diff-filter=D <prev>..<tag> -- <path>` answers it directly.
  - Ours today inside or adjacent to this scope, verified 2026-08-08: `Nav/SettingsTabs/Chat/CanvasSettings.tsx`, `Nav/SettingsTabs/Chat/__tests__/{CanvasSettings,ForkSettings}.spec.tsx`, `Nav/__tests__/AccountSettings.spec.tsx`, `Nav/ExportConversation/__tests__/ExportModal.spec.tsx`.
- **Rationale:** a local side-by-side on 2026-08-08 (0.8.4 vs a 0.8.7 preview) showed the brand surviving the new structure intact — logo, tenant banner and watermark all present. Identity there is the brand, not the layout. Defending the layout cost conflict batches in the 0.8.5-rc1 merge trial — a fresh dry-run merge of `librechat-v0.8.5-rc1` still reproduces over a dozen conflicting files across `Nav/` + `SidePanel/` (mostly content conflicts, plus modify/delete on upstream-deleted files) — across 74 files we had customized in those two directories. Over the full span this update covers — `librechat-v0.8.4` → `librechat-v0.8.7` — upstream touched **156** files in those two directories (60 of them by 0.8.5-rc1 alone). It is a bill that repeats every release and grows.
- **Reusable rule:** In sidebar-shell conflicts (scope above — *not* all of `Nav/`), take upstream, except for our own additive files, which the two-tag test identifies. Walk the migration table below on every merge and verify the brand visually before declaring the merge done.

#### Brand migration — walk this table on every merge

Our brand assets module is `client/src/utils/logoPath.ts` (`FAVICON_96`, `TENANT_BANNER`,
`PLATFORM_IMAGE`, `DEV_LOGO`, `PLATFORM_LOGO`). It is ours alone, upstream has never had it, and it
survives every merge untouched. Everything below is about the *call sites* — which are upstream
files, and are therefore where the brand gets silently dropped.

The left column is verified against `main` at 2026-08-08; the right column is the target state
after the 0.8.5-rc1 merge. **None of the target files exist yet.**

| Brand surface | Where it lives today (main) | Fate in 0.8.5-rc1 | Where it must land |
| --- | --- | --- | --- |
| Tenant banner, sidebar | `Nav/Nav.tsx` — the `bannerEnabled`-gated render block (plus import and src) | upstream **deletes** the file | new additive `UnifiedSidebar/TenantBanner.tsx`, mounted from `UnifiedSidebar/Sidebar.tsx` or `ExpandedPanel.tsx` — **not** `ConversationsSection.tsx` |
| Brand mark, sidebar | `Nav/NewChat.tsx` (incl. `data-testid="nav-brand-link"`) | file survives but upstream **renders it nowhere** (its only reference in upstream is a bare re-export in `Nav/index.ts`; `ExpandedPanel` has its own inline `NewChatButton`) | new additive `UnifiedSidebar/BrandLogo.tsx`, mounted from `UnifiedSidebar/ExpandedPanel.tsx` |
| Brand mark, collapsed sidebar | `Chat/Menus/OpenSidebar.tsx` | file survives, but **its contract changes** | port only the `FAVICON_96` image + `ChevronRight` hover swap onto upstream's signature — see the note below |
| Login banner | `Auth/AuthLayout.tsx` | file survives; conflicts | re-apply in place — outside this entry's scope, governed by #1 |
| Login logo | `Auth/AuthLayout.tsx` (`PLATFORM_IMAGE`) | file survives; conflicts | re-apply in place |
| Developers watermark | `Auth/AuthLayout.tsx` (`DEV_LOGO`) | file survives; conflicts | re-apply in place |
| Public page brand | `routes/Layouts/PublicPage.tsx` | ours alone — survives | unchanged |

#### What else crosses the boundary — check every row before calling the merge done

Replacing the shell breaks things *outside* it. These consumers stay ours (live rulings in CUSTOMIZATION_MAP) but bind
to symbols the shell stops providing. Verified against `librechat-v0.8.5-rc1` on 2026-08-08.

| Consumer (out of scope) | Binds to | What upstream does | Required action |
| --- | --- | --- | --- |
| `routes/Root.tsx` | owns `navVisible`/`setNavVisible`, publishes them as `ContextType` via `<Outlet context=…>`; imports `Nav`, `MobileNav`, `NAV_WIDTH` | renders `<UnifiedSidebar />` and a bare `<Outlet />`; `Nav/index.ts` stops exporting those; `ContextType` is deleted from `common/types.ts` | **the dangerous one — see below** |
| `Chat/Header.tsx` | `useOutletContext<ContextType>()` → `navVisible`, `setNavVisible`; passes the prop to `OpenSidebar` | context no longer carries them | repoint at `store.sidebarExpanded`; strip the prop |
| `Agents/Marketplace.tsx` | same context, and passes `setNavVisible` to `OpenSidebar`; passes `defaultLayout` to `SidePanelGroup` | same; and `SidePanelGroup` no longer takes `defaultLayout` (derives it via `useDefaultLayout`) | strip both props |
| `Chat/Presentation.tsx` | passes `defaultLayout` to `SidePanelGroup` | same | strip the prop |
| `Chat/Menus/TogglePanel.tsx` | our `sidePanelOpen` atom | upstream has no such atom (`sidebarExpanded` instead); the atom's only in-scope reader, `SidePanelGroup`, is replaced | repoint at `sidebarExpanded` or drop the toggle |

**`Root.tsx` is the one that will not announce itself.** Our copy is byte-identical to `librechat-v0.8.4`, so it merges
to upstream's version **with no conflict** — the merge never stops to ask. And because `common/types.ts` is ADDITIVE
("keep our type fields"), our `ContextType` survives the merge even though upstream deleted theirs, so
`useOutletContext<ContextType>()` still type-checks. The result compiles, passes tests, and hands `undefined` to the
header collapse animation and the open-sidebar button at runtime. Nothing in a normal merge catches this: not a
conflict, not `tsc`, not jest. Open the app.

The general shape, worth checking on any merge that replaces a component: when the thing being replaced *provides*
something — a context, an atom, an exported constant, a prop contract — the breakage lands on consumers that never
conflict, because they never changed.

**Two rows that will not survive a literal reading.**

`TenantBanner`: re-creating it from the import and src lines alone ships a bare `<img>`. The render
block also carries the `bannerEnabled` gate off `startupConfig.interface.tenantBanner`, the
`bannerError`/`erroredBannerSrc` state, and the `appTitle` text-tile fallback for when the image
404s. Port the behaviour, not the two cited lines. And mount it somewhere always visible: in
upstream's tree `ConversationsSection` is a *panel body* — registered as the `Component` of one nav
link in `useUnifiedSidebarLinks.ts` — so a banner mounted there disappears the moment the user
opens agents, prompts or files.

`OpenSidebar`: ours takes a required `setNavVisible` dispatch prop and drives `localStorage`; upstream's takes only
`className` and drives `store.sidebarExpanded`. The breakage runs **both ways**. Upstream's own code renders it propless
in four places — `Prompts/forms/PromptForm.tsx`, `Prompts/forms/CreatePromptForm.tsx`, `Chat/Header.tsx`
(`className="md:hidden"`) and `Agents/Marketplace.tsx` — so keeping our required prop fails to compile where those
files arrive. Our two customized copies (`Chat/Header.tsx` and `Agents/Marketplace.tsx`, both *outside* this scope with
live "keep ours"/SKIN rulings) pass the prop, so adopting upstream's signature without stripping it fails to compile at
ours too. Port only the `FAVICON_96` image and the `ChevronRight` hover swap onto upstream's signature, and strip the
prop at both of our call sites. Upstream also passes `md:hidden` in its header, so the brand mark becomes mobile-only
there.

> **Why there is no `merge=theirs` driver for this scope.** A `.gitattributes` driver over
> `UnifiedSidebar/**` was considered and rejected: it would resolve the mount files to upstream's
> version silently, deleting the very lines that hang the logo and the banner — no conflict, no
> warning, brand gone. A driver is only safe on paths we never edit, and mount points are edits by
> definition. (It would also depend on `merge.theirs.driver` being set in every clone — local
> config, not carried by `.gitattributes` — so it never removed the discipline it promised to.)
> The mechanical guard belongs on the other side: a check that **fails** when the brand stops being
> rendered. Land it with the merge that brings `UnifiedSidebar/` in.

---

### #8 · 2026-08-30 — Barra de ferramentas: de volta para a direita

**Não supersede #7.** A #7 decidiu adotar a *estrutura* do upstream, e isso
continua valendo — o `UnifiedSidebar/` é dele, a marca cavalga por cima. Esta
entrada trata só de **onde as ferramentas aparecem**.

- **Tag(s):** surge em `librechat-v0.8.5-rc1`.
- **Conflito:** o upstream fundiu as duas barras numa só à esquerda — histórico
  *e* ferramentas (parâmetros, agentes, favoritos, arquivos), com
  `SidePanel/SidePanel.tsx` deletado. O layout que a nossa base de usuários
  conhece tem histórico à esquerda e ferramentas à direita.
- **Decisão:** manter a divisão. Duas instâncias do `UnifiedSidebar` do
  upstream, uma por lado, em vez de ressuscitar o componente deletado.
- **Justificativa:** decisão de produto do dono, 2026-08-30 — *"nossos usuários
  são resistentes a mudanças de layout"*. A #7 mostrou que a **marca** sobrevive
  à estrutura nova; ela não disse que a **posição** é irrelevante para quem usa
  o produto todo dia.

**Como, e por que assim:** parametrizar o componente do upstream, nunca
bifurcá-lo. `side` no `UnifiedSidebar`, `variant` no `Sidebar`/`ExpandedPanel`,
um filtro por lado no `useUnifiedSidebarLinks`, um átomo próprio de expansão, e
a montagem da segunda instância no `Root.tsx`.

Custo medido no spike de 2026-08-30: **6 arquivos, ~94 linhas**, todas aditivas
(props opcionais com default e renders condicionais). A alternativa — restaurar
o `SidePanel.tsx` deletado — colocaria 47 arquivos em conflito por travessia, 8
deles *modify/delete*.

| arquivo | edição | commits do upstream em 0.8.4→0.8.7 |
| --- | --- | --- |
| `store/settings.ts` | átomo `toolsSidebarExpanded` | 5 |
| `hooks/Nav/useUnifiedSidebarLinks.ts` | parâmetro `side` | 2 |
| `UnifiedSidebar/UnifiedSidebar.tsx` | prop `side`, átomo e classes por lado | 2 |
| `UnifiedSidebar/Sidebar.tsx` | repassa `variant`, alça de resize espelhada | 1 |
| `UnifiedSidebar/ExpandedPanel.tsx` | `variant='tools'` sem novo-chat/conta/banner | 5 |
| `routes/Root.tsx` | monta `<UnifiedSidebar side="right" />` | 3 |

**Regra reutilizável:** em conflito nesses seis arquivos, **aceitar a versão do
upstream e reaplicar as nossas linhas por cima** — elas são aditivas por
construção, e é isso que as mantém baratas. Se um merge futuro tornar a
reaplicação cara, a saída é reabrir esta decisão, não bifurcar o componente.

**Verificar em toda travessia:** as duas barras abrem e fecham
independentemente; novo-chat, menu da conta e banner do tenant aparecem **uma
vez só**, à esquerda; e no mobile a barra da direita entra pela direita.

---

### #9 · 2026-09-11 — Sidebar: coluna única por barra, travada por spec

**Estreita a #8; não a revoga.** As duas barras continuam (a #8 decide *onde*),
mas o *formato interno* mudou na reunião de 11/09 com o Raniery e virou a
v0.3.1 (PR labschat#69): **a seção ativa expande PARA BAIXO, na própria
coluna** — nunca em coluna ao lado, que era o formato upstream e o da primeira
versão do nosso painel duplo (com as duas barras abertas o chat ficava
espremido entre quatro colunas).

- **Tag(s):** entra na `v0.3.1`.
- **O contrato:** no `ExpandedPanel.tsx`, o cabeçalho da barra é
  `expanded ? 'h-auto w-full' : 'h-full w-14'` — aberto, largura total com o
  conteúdo da seção **abaixo** (`flex-1` no `Sidebar.tsx`); fechada, tira de
  ícones de 56px. **Rótulos visíveis ao lado dos ícones na barra aberta**
  (`showLabel`): a base de usuários é mais velha, descobrir função por hover é
  barreira de uso — e é pelos rótulos que existe piso de largura. Piso e padrão
  foram recalibrados no fim de 13/09, após o relato "menus simples, largos
  demais, não consigo diminuir": **piso 260** (só garante a tira com rótulo,
  ~208px + respiro), **padrão 360** (paridade upstream) e largura guardada
  **por lado** (`side:width:left|right`) — antes as duas barras compartilhavam
  uma chave só, e o piso de 540 era também o padrão: dois painéis abertos
  comiam a tela e o drag só aumentava. `variant` full/tools segue a #8
  (novo-chat e conta só à esquerda), e `AccountSettings collapsed={false}`
  quando aberta: o nome do usuário fica visível no rodapé.
- **Travado por spec e por sensor** (desde 13/09): `ExpandedPanel.spec.tsx`
  carrega **12 asserções** do contrato (larguras, rótulo, `variant`, toggle) e
  o browser-smoke mede a **geometria ao vivo** (esquerda aberta com conteúdo
  >0px e rótulo; direita colapsada que expande com conteúdo >0px).

**⚠ A lição de 13/09 que emenda a regra reutilizável da #8.** A #8 mandava
"aceitar a versão do upstream e reaplicar as nossas linhas por cima" — válido
quando as nossas linhas eram aditivas (~94). O merge 0.8.6 encontrou o
upstream **REESCREVENDO** o `ExpandedPanel.tsx` (PR #12642) e a "reaplicação"
não aconteceu: o arquivo subiu com `h-full` fixo, sem `variant`, sem rótulos —
conteúdo da seção a 0px de altura, barras gigantes e vazias, nome do usuário
sumido. Terceiro sintoma do mesmo merge (crash do chat input, chaves i18n) e
sexta instância da classe "merge limpo não é merge completo". Registro
completo: `labschat-ansible/docs/labschat/incidente-2026-09-13-barras-gigantes.md`.

**Regra emendada:** nesses seis arquivos, conflito textual ou não, a travessia
só fecha com o diff pós-merge **mostrando as marcas do fork** (`variant`,
`showLabel`, `h-auto w-full`/`w-14`, `collapsed={false}`) e o spec de 12
asserções + o browser-smoke verdes. O arquivo deixou de ser "linhas aditivas
sobre o upstream" — é um contrato de layout com cerca própria. Se um merge
futuro tornar a reaplicação cara, a saída continua sendo a da #8: reabrir a
decisão, não bifurcar o componente.

### #10 · 2026-09-14 — Travessia 0.8.7 (registro de base)

- **Base mergeada:** `librechat-v0.8.7` = `9e74cc0e5` (merge-base com a main: `4f133f8955`).
- **Ramo:** `merge/upstream-0.8.7`, merge commit `af890fb0b` + fixes até `2865242ea`.
- **Raio:** 226 arquivos em colisão, 105 conflitos textuais. **fork-audit exit 0** (Tier A 0,
  Tier B 0, manifest 226 em `fork-audit/manifest-0.8.7.txt`).
- **tsc-ratchet:** baseline 66 → 0 — o 0.8.7 corrigiu os latentes do 0.8.6.
- **Aprendizados da travessia** (regra para a rc1/rc2):
  1. O husky/stash reverteu arquivos de trabalho duas vezes — conferir `git status` antes de
     cada commit de travessia e commitar cedo, em blocos menores;
  2. Specs que mockam `@librechat/data-schemas`/`librechat-data-provider` fino quebram quando o
     upstream adiciona exports consumidos em carga — espalhar `jest.requireActual` neles;
  3. O lockfile precisa do `unrun` (tsdown 0.22) ou o runner produz dist incompleto;
  4. `npm ci` em worktree limpa é o reproduktor de falha de CI que não aparece na árvore suja.

### Emenda #10 · 14/09 — Settings.tsx e o Tier B

**Settings.tsx adotou o dialog registry-driven do upstream (PR #13722).** O CUSTOMIZATION_MAP
marcava "Keep widened settings modal" (840px); a travessia deletou 283 das 286 linhas do fork.
Medido: o dialog novo é `md:w-[900px]` — MAIS largo que os 840px do fork — e
CanvasSettings/ForkSettings seguem montados (Chat.tsx:124,128). A customização foi superada,
não perdida. O tipo `ContextType` de Root.tsx ficou órfão em types.ts:607 (dívida menor).

**O Tier B do fork-audit foi deletado** (auditoria 14/09): "linha do fork ausente na tag
upstream" acusa adoções legítimas — a árvore SÃ da 0.4.7 já marcava 154 arquivos e a QUEBRADA
marcava os mesmos 154; piso estrutural, zero discriminação. O verde do relatório 0.8.7 tinha
saído de uma allowlist nunca commitada (a flag ignorava arquivo ausente em silêncio). Agora:
contratos como única camada, `--allowlist` é erro duro, e os contratos de MARCA que o #7
exigia finalmente existem (BrandLogo, TenantBanner, CanvasSettings, logoPath) — provados
VERMELHOS contra a árvore quebrada da v0.4.2.

### #11 · 2026-09-17 — O Tier B volta, com corte de autoria e duas faixas

**O veredito de 14/09 estava certo sobre o defeito e errado sobre a conclusão.**

O experimento que condenou o Tier B ("árvore SÃ da 0.4.7 marcava 154 arquivos e a QUEBRADA
marcava os mesmos 154") comparou duas árvores que **não continham travessia nenhuma**: v0.4.2
é de 12/09, v0.4.7 de 13/09, e o merge 0.8.7 (`af890fb0b`) é de 14/09. Nenhuma das duas podia
exibir "perda na travessia"; o 154 = 154 media o que o 0.8.7 ainda ia trazer, igual dos dois
lados. O sensor foi desligado por um teste que não o exercitava.

**O defeito real existia, e era outro:** o critério contava TODAS as linhas do pre-merge,
inclusive as que o fork herdou do upstream e nunca tocou. Quando o upstream reescreve o
arquivo, as herdadas somem legitimamente e entram na conta. O sinal ficava dominado por
herança, não por autoria.

**O que mudou (`scripts/fork-audit.cjs`):**

1. **Corte de autoria** — a linha só conta se estiver ausente da merge-base. Linha que já
   existia na base é do upstream, e perdê-la é adoção, não regressão.
2. **Duas faixas, porque perda tem duas formas:**
   - *bloco* (≥3 linhas contíguas): como somem função, guarda e comentário — `llm.ts` perdeu
     80 assim;
   - *costura* (linha isolada que casa import/require/export/`app.use(`/`path:`/`element:`/
     item de lista): como o fork pendura feature em arquivo do upstream. Sem esta faixa o
     sensor **não vê** `/d/admin` (5 linhas soltas), `adminInvites` (2) nem `toolCallValues`
     (2). Alargar o padrão devolve o ruído de 14/09 — mexer só com medição.
3. **`--base auto`** = merge-base(pre-merge, target), e os parâmetros da travessia passam a
   viver em `fork-audit/travessia.json`. O job de CI usava `--pre-merge origin/main`: em
   17/09 `origin/main` já era o próprio pós-merge, então o Tier B compararia a árvore consigo
   mesma. **Referência móvel em sensor é sensor desligado.**
4. **`scripts/fork-audit.selftest.cjs`** — a prova que faltava, e que roda ANTES da auditoria
   no CI. Opõe a travessia boa (0.8.7, deve zerar sob sua allowlist) à ruim (0.8.8, deve
   acusar cada alvo **nominalmente**). Asserção por alvo, não por contagem: foi um agregado
   que enganou em 14/09. Verificado que falha duro — sabotar a faixa de costura derruba três
   asserções.

**Medido:** 0.8.7 (auditada) 34 arquivos · 0.8.8 (com perdas) 81. A allowlist de 14/09
continua obrigatória e commitada, e nomear arquivo inexistente segue exit 2.

**Estado da árvore:** `fork-audit/allowlist-0.8.8.json` anistia 67 arquivos com motivo
`NAO TRIADO` — dívida declarada, a zerar antes da próxima travessia — e deixa **14 vermelhos**
de propósito: são as regressões confirmadas do merge `9c9c7cad2` (guard do gpt-5.6, cobrança
de web search, `toolCallValues`, `/d/admin`, `/policies`, `adminInvites`, cache de
customização, gate de service worker). O CI fica vermelho até elas serem corrigidas — é o
ponto.

**Emenda #11 · 17/09 — o que a revisão da própria cerca acrescentou.** Um `/code-review` do
commit inicial achou doze defeitos; três mudam o desenho e ficam registrados:

1. **A anistia passa a valer para a perda examinada, não para um número.** `maxLost` limitava
   QUANTAS linhas, não QUAIS: com budget 48, uma travessia futura podia derrubar 48 linhas
   *completamente diferentes* do mesmo arquivo e seguir verde — a dívida `NAO TRIADO` nunca
   expiraria, viraria permissão. Cada entrada carrega agora o `hash` do conjunto perdido, e
   perda diferente volta vermelha mesmo dentro do budget.
2. **`--allowlist-out` recusa sobrescrever a allowlist em uso.** O bloco de uso sugeria o mesmo
   caminho nas duas flags, e o esqueleto é escrito do zero: apontar as duas para o arquivo
   curado o reduzia às entradas ainda vermelhas e apagava todos os motivos. Medido na revisão:
   67 entradas viravam 14.
3. **O selftest lê a allowlist que o CI usa.** Sem isso, silenciar o vermelho era trivial —
   regenerar a allowlist dava budget aos 14, o gate ficava verde e o selftest passava do mesmo
   jeito, porque nenhuma prova abria aquele arquivo. Agora cada alvo é aferido contra as
   chaves de `travessia.json → allowlist`.

Também: comparação de discriminação não pode passar por vacuidade (`null * 1.5 === 0` fazia
`81 > null` imprimir ok); o casamento por alvo recorta a seção do Tier B antes (um contrato
novo no Tier A satisfaria a asserção com o Tier B cego); allowlist ilegível sai 2, não 1.

**E o pin é SHA, nunca tag.** `librechat-v0.8.8-rc2` aponta para `f9f1b2fb9`, mas a travessia
mergeou `8d463f44f` — árvores idênticas, commits distintos, porque o mirror está quebrado
desde 12/09 e re-namespaceou as tags. A tag **não é ancestral do pós-merge**. A guarda contra
pin atrasado é por convenção de mensagem (`merge(upstream): … — travessia`) e não por
topologia: o segundo pai do merge de travessia é o ramo de integração *dela mesma*, portanto
descendente do alvo e indistinguível de uma travessia posterior por ancestralidade pura. Ela
falha para o lado de não bloquear — travessia mergeada por PR não casa, e aí se cala.

**Emenda #11 (2a) · 17/09 — a segunda revisão achou a contradição central.**

A allowlist semeada anistiava **13 suítes**, e as duas maiores eram
`api/server/controllers/agents/__tests__/callbacks.spec.js` (76 linhas, o
`describe('extractSearchCost')` inteiro) e `packages/api/src/endpoints/openai/llm.spec.ts`
(31, com `samplingRejectedModels`). Isto é: a análise que motivou toda esta cerca concluiu que
**a travessia passou verde porque as regressões e seus testes caíram no mesmo commit** — e a
primeira allowlist dispensou exatamente esses testes. Alguém corrigiria os 14 vermelhos, o
audit ficaria verde, e todo sensor capaz de pegar a reincidência seguiria deletado.

Regra nova: **`NAO TRIADO` não vale para suíte.** Perder um teste é perder o sensor, não uma
linha. O script ignora o budget quando o motivo de um arquivo de teste é a anistia genérica, o
esqueleto nasce com o texto certo para suítes, e a prova [6] do selftest afere isso contra a
allowlist que o CI usa. As 13 suítes mais `Auth/Footer.tsx` (perdeu `usePolicyLinks`, hoje
código morto — o hook, seu índice e seu spec ficaram sem consumidor) saíram da anistia: os
vermelhos vão de **14 para 28**.

Outras correções da rodada:

- **Cobertura declarada.** O Tier B confere a interseção fork × upstream — **304 dos 616**
  arquivos que o fork customizou. O PLAYBOOK prometia "ALL files"; a promessa foi corrigida e
  o relatório passa a imprimir quantos ficaram fora. Existe `--escopo total` para a travessia.
  Medido antes de decidir: dos 312 fora do escopo, **4** acusam perda, e 3 são edições da
  própria branch de trabalho — cobrir tudo por padrão trocaria um buraco quase vazio por ruído
  de manutenção permanente, porque `--post-merge` costuma ser HEAD.
- **A guarda anti-pin-atrasado emudecia.** `--max-count=200` era aplicado ANTES do filtro de
  subject; 200 merges acima da última travessia e ela voltava vazia. O `--grep` do git é
  aplicado antes de qualquer teto.
- **Alvo fora da árvore sai 0, não 2.** Numa branch cortada antes da travessia (ou num revert)
  não há o que auditar; derrubar o job com erro de configuração ensina o time a ignorá-lo.
- **Entradas de allowlist obsoletas** viram nota: sem isso a anistia sobrevive ao motivo que a
  justificava e fica de pé esperando uma perda futura.
- A prova [4] afere a mensagem, não só o exit 2 — que é o código de toda falha de configuração.

**Emenda #11 (3a) · 17/09 — a correção anterior tinha desligado os contratos.**

A 2a revisão pediu que alvo fora da árvore saísse 0 em vez de 2 (branch cortada antes da
travessia não tem o que auditar). A correção saiu cedo demais: **antes do Tier A**. Efeito
medido — `--target librechat-v0.8.8-rc2` (a tag espelhada, que não é ancestral do pós-merge)
fazia o audit INTEIRO passar verde sem conferir contrato nenhum, e a tag é exatamente o erro
que se vai cometer. Agora a guarda só pula o Tier B e anota; os contratos valem em todo push,
como o job original dizia. O caminho virou a prova [7] do selftest — que descobriu de quebra
um `ReferenceError` de TDZ nele.

Outras, todas da 3a rodada:

- **O `hash` punia melhora.** Comparar o conjunto inteiro fazia restaurar 10 das 88 linhas
  anistiadas de `style.css` fechar vermelho por uma correção estrita, e com `--post-merge HEAD`
  qualquer PR que tocasse uma dessas linhas herdava o vermelho. Passou a `hashLinhas`, um hash
  por linha: subconjunto passa, linha NOVA acusa.
- **A guarda de pin invertia o próprio fail-open.** O `--grep` do git casa a mensagem inteira,
  então merges de PR cujo corpo cita `merge(upstream):` entram na lista — foi assim que as
  travessias 0.8.5 e 0.8.6 deste repo foram mergeadas. Filtrar por subject e seguir com o
  primeiro sobrevivente faria a guarda apontar a travessia ANTERIOR e exigir atualizar um
  `travessia.json` já correto. Agora, se o merge mais recente não vier no formato conhecido, a
  guarda se cala e anota. Silêncio é o fail-open; apontar a errada não é.
- **`--allowlist-out` não sobrescreve arquivo existente**, com ou sem `--allowlist`: a guarda
  anterior vivia dentro do `if (args.allowlist)`, então rodar só com `--allowlist-out` sobre o
  arquivo da travessia dava o mesmo estrago que ela existia para impedir.
- **`triado: true` é campo, não substring.** O texto-modelo que o gerador escrevia para suítes
  citava a própria expressão reservada: quem escrevesse a justificativa real e deixasse a frase
  de exemplo ficava com a anistia inerte e sem aviso.
- **"Obsoleta" e "fora do escopo" são coisas diferentes.** O manifest muda a cada travessia;
  mandar remover uma anistia só porque o upstream não tocou o arquivo desta vez a apaga, e a
  travessia seguinte volta vermelha sem motivo registrado.
- `ARQUIVO_DE_TESTE` é exportado do sensor e consumido pelo selftest — duplicá-lo faria a
  prova [6] envelhecer sozinha, que é o argumento que este mesmo arquivo usa contra repetir o
  SHA do pin.

### #12 · 2026-09-17 — O que a travessia 0.8.8 levou, e o que a restauração ensinou

O Tier B ressuscitado (#11) acusou **28 arquivos**. Todos corrigidos ou anistiados com motivo;
o gate fecha VERDE. O padrão, em quase todos: **a peça continuou viva na árvore e só o ponto de
montagem caiu** — por isso o build passou, as suítes passaram e nada acusou.

**Produção.** O guard de sampling do `gpt-5.6` (3ª reincidência — o 0.8.6 já o derrubara em
`122be265f`), com os dois padrões mantidos SEPARADOS como a MERGE NOTE exige. O reexport de
`toolCallValues`, que fazia `callbacks.js:128` estourar `TypeError` no caminho de busca web. A
cobrança de busca hospedada (`search_cost`, `prepareFixedSpend`) — `prepareFixedSpend` seguia
vivo em `transactions.ts`, sem chamador.

**Costuras.** `/d/admin`, `/policies`, `/api/admin/invites`, `POST /regenerate_title` (cadeia de
quatro elos: `titleLimiters.js` vivo → `limiters/index.js` sem reexport → `convos.js` sem import
nem rota → controller órfão), o `/health` condicional, o cache de `/assets/customization/`,
`askSecret` (dois scripts de `config/` o importam e quebrariam em runtime), `MCPServer` no
`delete-user`, e os reexports de `agents`, `prompts` e `utils`.

**Gates.** `check-sw-invariants` voltou aos dois Dockerfiles; `&&` no lugar de `;`.

#### O que a restauração ensinou, e que vale para a próxima

1. **Restaurar o produtor sem o consumidor não restaura nada.** O bloco de busca hospedada
   voltou inteiro ao `llm.ts` e ficou **inalcançável**: `config.ts` perdera
   `serverToolsStreaming: options.customParams?.serverToolsStreaming`, o único caller. O spec
   passava porque chama a função direto. Ao restaurar um bloco, procure quem o chama — e
   confira que o sensor cobre AQUELA forma de perda (não cobria; ver #11, 3ª emenda).
2. **Suíte restaurada é a prova de que a correção chegou ao artefato.** O
   `describe('extractSearchCost')` de volta FALHOU em `toolCallValues` undefined: o `dist` do
   `data-schemas` estava atrás do fonte. Sem ele, a correção teria sido reportada como pronta
   sem nunca alcançar o runtime. **Rebuilde o pacote antes de crer no verde.**
3. **`require` estático pode ser incompatível com os mocks das suítes.** Reenxertar
   `/regenerate_title` com require no topo derrubou **21 suítes de rotas (75 testes)** — a
   cadeia de agents executa `new ImageService(...)` e `math(BAN_INTERVAL, 20)` em carga de
   módulo desde o 0.8.8, e os mocks daquelas suítes são finos por desenho. Engrossar o mock vira
   cascata (`ImageService` → `math` → `PrincipalType`). Resolver o controller **dentro do
   handler** corta na origem.
4. **`ci:local` pega o que o jest não pega.** Dois defeitos meus só apareceram ali: seis `it()`
   duplicados (`oxlint jest(no-identical-title)`, do recorte que trouxe testes já existentes) e
   uma linha em branco que quebrava `oxfmt --check` no repo inteiro.
5. **Recorte de bloco por índice de linha quebra arquivo; por balanceamento de chaves, não.**
   Quebrei o `llm.spec.ts` duas vezes antes de trocar a técnica.

#### Aberto, de propósito

- **`Auth/Footer.tsx`** — o fork trocou o rodapé do login por um menu (tema + políticas via
  `usePolicyLinks`); o HEAD tem os links diretos do upstream. **Não é regressão funcional**: as
  rotas voltaram e o rodapé do upstream as alcança. É colisão de identidade, e a skill manda
  parar e perguntar. `usePolicyLinks` segue sem consumidor até a decisão.
- **`spendTokens.spec.ts`** — o fork removera o teste do upstream sobre o "former premium
  threshold" de `claude-opus-4-6` dizendo que o modelo TEM degrau na tabela do fork. Hoje o teste
  do upstream passa. Conferir contra `pricing/provider-costs.yaml` antes de decidir: preço não se
  mexe por inferência.
- **45 entradas `NAO TRIADO`** na allowlist da travessia. Dívida declarada, a zerar antes da
  próxima.
- **`graphify-out/` segue versionado** (~550 mil linhas), consequência do mesmo `.gitignore`
  normalizado em 14/09. Só a exceção das skills foi restaurada aqui.

### #13 · 2026-09-18 — Quatro papéis sobre o mesmo PR, e o que a medição disse do Tier B

Quatro leitores independentes sobre o PR #77, **com papéis diferentes em vez de fornecedores
diferentes** — auditor (Opus), advogado do diabo (Opus), revisor de dados/cobrança (DeepSeek
v4-pro) e red team de campo (GLM 5.3), os dois últimos agênticos pelo OpenRouter. Os achados
**quase não se sobrepuseram**: cada papel viu o que os outros não viram.

Regra aplicada em todos: **nada entra por leitura**. Dois achados não sobreviveram à
verificação e um foi calibrado.

#### O que a medição disse do desenho (advogado do diabo, reproduzido)

| classificação | 0.8.7 (boa) | 0.8.8 (ruim) | razão |
|---|---|---|---|
| só corte de autoria | 66 arq | 188 arq | **2,85** |
| só faixa bloco | 21 | 55 | 2,62 |
| bloco + costura (atual) | 40 | 91 | **2,27** |
| faixa costura sozinha | 92 linhas | 96 linhas | ~1,0 |

**As faixas pioram a razão de discriminação.** Toda a capacidade de separar travessia boa de
ruim vem do corte de AUTORIA; a faixa de costura é um piso de ruído quase constante.

**Decisão: manter as faixas, com a medição registrada.** A razão não é a única métrica — a
costura é o que faz o relatório NOMEAR o ponto de montagem, e foi assim que três perdas reais
apareceram (`serverToolsStreaming`, o mock de rota em duas suítes, o namespace de
`TITLE_LIMIT`). O preço é ~95 linhas de triagem por travessia. Quem revisitar decide com o
número na mão, não por intuição.

**A alternativa proposta (classificar SÍMBOLOS em vez de linhas) foi testada e é pior:** razão
2,05 e pega **3 dos 10 alvos**. O motivo é estrutural e vale registrar, porque desqualifica a
família inteira de soluções por "identificador que sumiu": nesta travessia o padrão dominante é
*peça viva, costura cortada* — na árvore pós-merge `AdminDashboard` seguia em 4 arquivos,
`toolCallValues` em 5, `adminInvites` em 6. **O símbolo não some; só a montagem some.**

#### Teses que NÃO procederam

- **"`merge=ours` no `.gitattributes` trataria a causa"** — `2fec80a49` tem **um pai só**: é
  commit comum na branch de integração, não resolução de merge. Nenhum driver de merge roda aí.
  E `merge=ours` não funciona sem `merge.ours.driver` no config local (testado em git 2.53).
- **"`/health` 503 causa CrashLoop na frota"** (red team) — o serviço do app **não tem
  healthcheck** no compose (só o mongodb tem), e o gate de deploy tolera **10 minutos**
  (`retries: 60, delay: 10`). O revisor marcou "lado ansible inacessível daqui", honestamente.

#### O que procede e fica em aberto

- **A guarda de pin atrasado cala em 40% dos formatos históricos**: 2 das 5 travessias foram
  mergeadas como `Merge pull request`, que não casa a convenção `merge(upstream):`.
- **O CI roda `--escopo manifest`, mas o PLAYBOOK exige `total`** para fechar travessia. São
  312 arquivos fora do escopo do que o CI executa. A linha do playbook foi escrita neste mesmo
  trabalho — a contradição é nossa.
- **A triagem não acumula**: allowlist 0.8.7 e 0.8.8 têm **zero** arquivos em comum. Julgamento
  caro ("aqui a adoção do upstream é legítima") é write-once. Colide com a `SKILL.md`, que
  existe para *acumular* decisões — o lugar durável é `contracts.json` ou este arquivo.
- **`/api/admin/*` do upstream não filtra por tenant.** Os convites foram escopados neste PR;
  `/api/admin/users`, montado na main, continua listando o pool inteiro do host. Num host
  multi-app (o `fiepi` roda capybara/senai/sesi sobre um mongo) isso é e-mail de uma marca
  visível na outra.

### #14 · 2026-09-18 — Julgamentos duráveis da triagem do Tier B (para a próxima travessia reusar)

A allowlist é chaveada por (travessia, hash das linhas), então **nada nela sobrevive à travessia
seguinte** — medido: `allowlist-0.8.7` e `allowlist-0.8.8` têm zero arquivos em comum. A
`SKILL.md` existe para acumular decisões; a allowlist, por construção, não acumula. Então o que
é julgamento DURÁVEL migra para cá, e a allowlist fica só com o hash efêmero.

Estes valem enquanto o upstream não mudar de rumo. Na próxima travessia, confira antes de
reaplicar — mas parta daqui, não do zero:

| área | julgamento | por quê |
|---|---|---|
| `data-provider/src/messages.ts` | **adoção legítima** | o upstream implementou as MESMAS duas passadas que o comentário do fork descrevia (indexa no primeiro `for`, liga no segundo) e ainda acrescentou guard de auto-referência |
| `data-provider/src/file-config.ts` | **falso positivo funcional** | o upstream reescreveu `mergeFileConfig` e já faz `convertStringsToRegex` para ocr e text; mudou assinatura, não comportamento |
| `data-provider/src/request.ts` | **só comentário** | o cast do axios sobreviveu; caiu a nota que o explicava |
| `packages/api/src/stream/interfaces/IJobStore.ts` | **só documentação** | o campo `search_cost` sobreviveu; caiu o comentário |
| `api/server/middleware/moderateText.js` | **perda de OBSERVABILIDADE** | o fork logava as categorias sinalizadas; a moderação bloqueia igual. Restaurar é barato |
| `client/src/routes/Dashboard.tsx` | **adoção legítima no resíduo** | o catch-all apontava para `/d/prompts`, página que o upstream removeu ao trocar prompts por dialog (PR #14695) |
| `client/src/components/Auth/Footer.tsx` | **decisão do dono, 17/09** | o rodapé do login fica com os links diretos do upstream; o menu do fork não volta. `usePolicyLinks` foi removido como órfão |
| `client/src/hooks/index.ts` | **remoção deliberada, não perda** | consequência da decisão acima |
| `packages/data-schemas/src/methods/spendTokens.spec.ts` | **PENDENTE, não resolvido** | o fork removera o teste do upstream sobre o "former premium threshold" de `claude-opus-4-6` dizendo que o modelo TEM degrau na tabela do fork; hoje o teste passa. **Conferir contra `pricing/provider-costs.yaml` antes de decidir — preço não se resolve por inferência** |

**Dívida nomeada, com prazo:** 6 suítes menores (`index.spec.js`, `FileContainer.spec.tsx`,
`convoStructure.spec.ts`, `Registration.spec.tsx`, `AgentCard.spec.tsx`, e
`convos-duplicate-ratelimit.spec.js`) têm perda REAL do fork, restauração adiada por escopo
deste lote. **Restaurar antes da 0.8.9** — perder suíte é perder sensor, e foi assim que a
0.8.8 passou verde.

### #15 · 2026-10-10 — Travessia 0.8.8 stable (registro de base)

- **Base mergeada:** `librechat-v0.8.8` = `e8f3be086` (merge commit `e20b4b8e7`; pre-merge `f31203835`; merge-base v0.8.7 `9e74cc0e5` — a rc2 fora mergeada de commit re-namespacado não-ancestral).
- **Skips:** `librechat-v0.8.8-rc3` e `librechat-v0.8.8-rc4` PULADOS — superseded pela stable (emenda 12/09). Mirror reparado em `3fcc54b55` (remote idempotente).
- **Raio:** 1243 conflitos (694 UU + 526 AA) + 23 modify/delete. Resolução: 983 theirs-puro (árvore==rc2), 47 ghost ours, 55 cirúrgicos via `git merge-file` base=rc2.
- **Preço (decisões aplicadas, âncora `pricing/provider-costs.yaml`):** cache write gpt-5.6/terra/luna corrigido a 1.25× do input (surtax OpenAI — subcobrado desde sempre); sonnet-5-5/5.5 alinhados à família fork 3/15 (intro 2/10 venceu 31/08); `premiumCacheTokenValues` portada ao `getCacheMultiplier`; âncoras premium_tier novas (gpt-5.4, gpt-5.6-luna). **Pendente de conferência:** claude-sonnet-5, gemini-2.5-flash-image, glm-5, gpt-5.6-terra(cache) sem âncora própria no yaml (não servidos hoje).
- **i18n:** 41 overrides mantidos por critério objetivo (valor≠rc2 = edição deliberada da casa); 38 evoluídas adotadas (valor==rc2); 505 novas + pt-BR 543.
- **Gates:** tsc-ratchet 0/0; data-schemas 97 suites/3514; api unit; data-provider; build 5/5; parity 3331=3331; check-neutered; static-checks; ox lint.
- **Aberto, de propósito:** 12 suites do client (64 testes) e Tier B 507 a triar (`fork-audit/allowlist-0.8.8-stable.json` esqueleto) — fixes em commits próprios, como a 0.8.7 (af890fb0b→2865242ea).

### #15 · 2026-10-12 — A base upstream da imagem vem do `appVersion` do Chart; a label nunca bloqueia nada

- **Tag(s):** surgiu depois da travessia 0.8.8-rc2, ao rotular a imagem com a base
  (`io.labschat.upstream.version`, plano do painel E2b).
- **Scope:** `appVersion` de `helm/librechat/Chart.yaml`; campo `tag` de
  `fork-audit/travessia.json`; `scripts/upstream-version.cjs` (o único leitor) e a prova dele,
  `scripts/upstream-version.selftest.cjs`; o passo `Read the upstream base` do `labschat-image`, o
  bloco workflow-guard do job `changes` do `labschat-ci` (job próprio até 14/10, labschat#123), o
  `local-ci`, o `precheck` e o `release-rehearsal`.
- **Decision:**
  - **macro** — a label é INFORMATIVA e **nunca bloqueia nada**: CI, pre-push, release nem o
    build da imagem. O único vermelho ligado a ela é a prova do leitor, que é quem garante a saúde
    dele: sensor sem dentes é o defeito que não pode passar calado. A prova roda sempre no
    job `changes` do `labschat-ci` e no `local-ci`, e no `precheck` quando `scripts/upstream-version*`
    mudou.
    O `release-rehearsal` mostra, sem falhar, se a tag ensaiada levaria a label e por que não.
  - **macro** — a fonte é o `appVersion` do Chart do upstream, sem o `v`: o upstream sobe esse
    campo no próprio commit de release (bate com a tag de 0.8.5-rc1 a 0.8.8) e ele chega pelo
    merge, sem ninguém precisar lembrar. A label de toda imagem, release ou lab, sai dali. Forma:
    `X.Y.Z` com prerelease opcional nas grafias do upstream (`-alpha`, `-beta`, `-rc`, com ou sem
    ponto e número), mantido como veio.
  - **micro** — conferências, todas aviso e todas coletadas antes de sair: Chart ausente,
    ilegível (diretório, permissão — com o código do erro) ou sem `appVersion` utilizável;
    `travessia.json` ausente, ilegível (distinto de JSON inválido), JSON inválido, `tag` fora da
    forma, `tag` com `v` simples e `tag` com o nome espelhado `librechat-v` (mensagens distintas;
    a #11 proíbe o segundo); divergência Chart × `tag` — como o upstream sobe o `appVersion` no
    próprio commit de release, ela indica tipicamente travessia errada (o merge trouxe outra
    base) ou `tag` esquecido: confira `target` e `preMerge`. O fork-audit cobra o que ele mesmo
    lê de `travessia.json`; não se duplica aqui.
  - **micro** — lab: a tag vai ao leitor (`--tag-lab`), dono da única regex, ancorada nas duas
    pontas: base reconhecida só em `homolog-<base>[-<payload>][-rN]`. Divergindo
    do Chart, a label é OMITIDA (valor suspeito no artefato é pior que nenhum). A semente
    `homolog-0.4.7` tem a forma só-base: é lida como base 0.4.7, diverge e omite — seguro, e sem
    heurística para adivinhar o que é payload. Qualquer outra forma é "base não reconhecida": só
    avisa, e a label segue do Chart.
  - **micro** — o código de saída só diz se há label e por que não (0 label; 3 Chart
    inutilizável; 4 tag de lab diverge; 5 falha interna; 64 uso). O leitor segura as próprias
    exceções: viram aviso de texto fixo e código 5, nunca pilha no log — então nenhum chamador
    precisa sanitizar a saída dele. No `labschat-image`, qualquer código sem label — inclusive
    64 ou node ausente — só tira a label: aviso, e o motivo no summary, junto com os avisos de
    uma saída 0 (divergência com a travessia, tag sem base reconhecida).
  - **micro** — o leitor é node puro, como o fork-audit. Argumento desconhecido ou repetido é
    erro de uso. O `appVersion` sai com aspas e comentário removidos (comentário YAML exige
    espaço antes do `#`) e BOM no início do arquivo descartado; chave repetida no topo, lixo
    depois da aspa e espaço DENTRO das aspas (parte do valor, não aparado) são recusados.
    `--anotar` escreve os avisos como `::warning::`, e nenhum leva texto cru dos arquivos nem
    da tag (uma linha `::…` viraria comando no runner).
- **Rationale:** oito versões antes desta, na mesma PR. `git describe --match 'librechat-v*'`
  respondia **0.8.7 na main com o 0.8.8-rc2 já dentro** (`8d463f44f`, via `9c9c7cad2`): pelo
  mesmo motivo do pin por SHA da emenda de 17/09 na #11, nenhuma tag 0.8.8 é ancestral do
  pós-merge, e o describe cai na tag ancestral mais próxima, não na maior. Um `UPSTREAM_VERSION`
  na raiz era uma segunda declaração e um passo a mais para esquecer; o `tag` de `travessia.json`
  como fonte dependia de alguém atualizá-lo. Falhar a main por divergência, ou mesmo por forma
  do `travessia.json`, trocava uma label informativa por um bloqueio, em duplicata do que o
  fork-audit já cobra — a divergência é sinal para conferir a travessia, não motivo para parar a
  main.
- **Reusable rule:** a base upstream da árvore é o `appVersion` do Chart do upstream; a label
  nunca bloqueia, só a prova do leitor; o `tag` de `travessia.json` acompanha a travessia, como
  sempre, sem prefixo. Nunca derive a base de tag `librechat-v*`.

### #16 · 2026-10-13 — Token de tema novo do upstream: herda do irmão só onde a medida manda

- **Tag(s):** travessia 0.8.8 (achado na matriz tenant-theme do labschat-ansible com o fork na 0.7.1).
- **Scope:** tokens de cor que o upstream cria e que o `theme.css` dos tenants não declara —
  na 0.8.8: `--text-muted`, `--chart-widget-surface`, `--chart-widget-stroke`,
  `--status-verified`, `--switch-unchecked`, `--series-8` e `--syntax-*` (8). Defaults em
  `client/src/style.css`; lista de conversão hex → tripleta, com a versão mínima de cada token,
  em `labschat-ansible/scripts/theme-css-converter.py`.
- **Conflict:** o upstream traz os defaults do Click UI e, para tema que antecede o token, uma
  regra de herança no `applyTheme` (`text-muted` ← `text-tertiary`, `chart-widget-*` ←
  `surface-primary`/`border-light`, `status-verified` ← `status-success-strong`). Essa regra só
  roda para tema em runtime; o `theme.css` do tenant e a paleta repintada do fork (`/* fork */`)
  ficam com o default cru.
- **Decision:**
  - **macro** — o default do upstream fica, a menos que a medida contra a paleta do fork e de
    cada tenant mostre defeito. Onde mostra, o token herda de um irmão por `var(--irmão)` no
    `style.css`, escolhido pela MEDIDA em todas as paletas — não pela regra do `applyTheme`, que
    pode errar: `surface-primary` é a própria página (`--presentation`) em todos os tenants.
  - **micro** — só o modo escuro muda `chart-widget-*`: no claro o `InsightsView` não usa os
    tokens, e o valor do upstream fica.
  - **micro** — escuro: `chart-widget-surface` ← `surface-hover` e `chart-widget-stroke` ←
    `border-medium` (o stroke é também o fundo do select em hover/aberto, sobre
    `surface-tertiary`). Critério: painel ACIMA da página em ≥ 1,15:1 (o degrau do Click UI no
    zinc é 1,20; o hover do fork sobre a superfície também) e hover × repouso do select ≥ 1,2:1.
    Medido no Chromium com o `theme.css` convertido de cada tenant:

    | paleta (tenants) | página | painel | painel/página | select | hover | hover/select | borda/painel |
    |---|---|---|---|---|---|---|---|
    | Click UI antes, marinho (fork, code_academy, grupo-ativa, labschat-ai) | `#202d37` | `#282828` | 1,05 **abaixo** | `#2a3a47` | `#323232` | 1,10 | — |
    | Click UI antes, zinc (ja, lerote, sebrae_pi, senai, sesi) | `#18181b` | `#282828` | 1,20 | `#3f3f46` | `#323232` | 1,23 | — |
    | marinho | `#202d37` | `#2a3a47` | 1,20 | `#2a3a47` | `#3b4d5c` | 1,34 | 1,34 |
    | zinc (ja, lerote, sebrae_pi) | `#18181b` | `#2a2a2d` | 1,24 | `#3f3f46` | `#52525b` | 1,35 | 1,85 |
    | zinc (senai, sesi) | `#18181b` | `#3f3f46` | 1,70 | `#3f3f46` | `#52525b` | 1,35 | 1,35 |

    Descartados pela mesma medida: `surface-primary` (1,00, painel some na página),
    `surface-secondary` (abaixo da página na marinho), `surface-tertiary` (dois degraus no zinc,
    1,70, e select da cor do painel em toda paleta); `border-light` e `surface-hover-alt` como
    stroke (1,00 no zinc). Onde o select tem a cor do painel (marinho, senai, sesi), a borda
    `border-medium` dele o separa. Risco aceito: um tenant que tinja o `surface-hover` no escuro
    tinge o painel junto.
  - **micro** — `text-muted` fica no default: passa AA em todos os tenants (mín. 5,11:1 claro,
    6,93:1 escuro), e a herança do `applyTheme` (`text-tertiary`) reprova no grupo-ativa e na
    paleta do fork (3,34:1 no escuro) — o contrato do `Footer` do upstream é AA.
  - **micro** — `status-verified` fica no default azul: o verde da herança perde para ele em
    todo cartão medido, e o spec do upstream separa as duas cores de propósito.
  - **micro** — `switch-unchecked`, `series-8` e `syntax-*` ficam no default: nenhum tenant
    repinta os irmãos (`gray-*`, `series-1..7`), e o switch tem o mesmo valor da 0.6.16 (lá em
    HSL).
  - **micro** — todo token novo consumido como tripleta entra no conversor do ansible com a
    versão do fork em que passou a ser lido assim (os 14 da 0.8.8: 0.7.0). Abaixo dela o
    conversor não toca o token: a 0.6.16 lê `--switch-unchecked` em HSL.
- **Rationale:** a herança "pelo irmão" do upstream foi escrita para tema de terceiro; aplicada
  às cegas, ela reprovaria AA no rodapé e apagaria o painel do Insights na página. Medir é barato
  (as cores estão nos `theme.css`), e o `var()` no `style.css` evita copiar hex em oito
  arquivos de tenant.
- **Em aberto, de propósito:** no escuro, o selo verificado fica abaixo de 3:1 no hover do
  cartão (`surface-tertiary`: 2,83:1 na paleta do fork, 2,52:1 nos tenants zinc), e o switch
  desligado fica em 2,45:1 na paleta do fork. Pede valor ajustado de design, não herança.
- **Reusable rule:** token de cor novo do upstream → entra no conversor do ansible com a versão
  mínima, se for tripleta; o valor fica no default salvo defeito medido contra os tenants, e aí
  herda, por `var()` no `style.css`, do irmão que a medida aprova em TODAS as paletas.
