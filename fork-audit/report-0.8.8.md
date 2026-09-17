# fork-audit — 2026-09-17T18:05:25.358Z

- base: `9e74cc0e57b395926122bd4062c1fcedc48ed465` · target: `librechat-v0.8.8-rc2`
- pre-merge: `a9994b049` · post-merge: `HEAD`
- manifest: 304 arquivo(s) em colisão

## Tier A — contratos violados: 0

## Tier B — perda de conteúdo do fork: 14 arquivo(s) (301 conferidos)

- `packages/api/src/endpoints/openai/llm.ts` — **81** perdida(s), permitidas 0 (bloco 80, costura 1)
    - `* `gpt-5.6` rejects the sampling parameters, and the versioned exception below`
    - `* does not cover it. Measured 2026-09-01 with a live key, one parameter per`
    - `* request, against `/v1/chat/completions` and `/v1/responses`:`
    - `*   parameter           gpt-5.6-luna        gpt-5.4-mini`
    - `*   temperature: 0.7    400 (only 1)        200`
    - `*   top_p               400                 200`
    - `*   frequency_penalty   400                 200`
    - `*   presence_penalty    400                 200`
    - _… e mais 73_

- `Dockerfile` — **13** perdida(s), permitidas 0 (bloco 13, costura 0)
    - `# `&&`, não `;`. Encadeado com `;` o RUN saía com o status do `npm cache clean``
    - `# e um build de client QUEBRADO passava batido: `.dockerignore` não exclui`
    - `# `client/dist`, então o `COPY . .` acima traz o dist local de quem rodou o`
    - `# build, e a imagem sairia com o client de ontem — com o gate abaixo aprovando`
    - `# aquele artefato velho, porque ele existe e é coerente. O sensor de sw.js só`
    - `# acusaria se o diretório não existisse.`
    - `# Mesmo gate do Dockerfile.multi, para a simetria não depender de qual arquivo`
    - `# alguém usa: uma NavigationRoute apontando fora do precache faz o sw.js lançar,`
    - _… e mais 5_

- `packages/api/src/agents/usage.ts` — **13** perdida(s), permitidas 0 (bloco 12, costura 1)
    - `* Provider-hosted tool charges (web search): fixed credits, rate 1, no model`
    - `* on the doc (see prepareFixedSpend). Sums every usage entry's search_cost —`
    - `* a single message can span several LLM calls (agents/tool loops).`
    - `const searchCostTotal = collectedUsage.reduce((sum, usage) => sum + (usage?.search_cost ?? 0), 0);`
    - `if (searchCostTotal > 0) {`
    - `const searchTxMetadata: TxMetadata = {`
    - `const entry = prepareFixedSpend(searchTxMetadata, { amount: searchCostTotal });`
    - `if (entry) {`
    - _… e mais 5_

- `Dockerfile.multi` — **8** perdida(s), permitidas 0 (bloco 8, costura 0)
    - `# O gate confere o sw.js do `build:ci` (NODE_ENV=development, sw.js expandido);`
    - `# ESTE é o build que vai ao ar (NODE_ENV=production, terser, sw.js minificado).`
    - `# Conferir só o primeiro deixava passar qualquer divergência que existisse`
    - `# apenas no caminho de produção — e é justamente o artefato de produção que`
    - `# ficou meses com um service worker que não instalava. O script não tem`
    - `# dependência alguma além de fs/path, então roda com o node do estágio.`
    - `COPY config/check-sw-invariants.js /app/config/check-sw-invariants.js`
    - `RUN node /app/config/check-sw-invariants.js /app/client/dist`

- `api/server/index.js` — **7** perdida(s), permitidas 0 (bloco 6, costura 1)
    - `app.get('/health', (_req, res) => {`
    - `// 200 incondicional bootava "saudável" sem config nenhuma carregada —`
    - `// o Docker via verde e o tenant via tela branca. Agora o /readyz decide.`
    - `// 0.8.7: o asset-404 virou `createSpaFallback` no upstream (a semântica`
    - `// nasceu aqui no fork — /assets|locales + extensão — e subiu como regex`
    - `// de extensão, mais ampla). Arquitetura deles adotada.`
    - `app.use('/api/admin/invites', routes.adminInvites);`

- `client/src/routes/index.tsx` — **7** perdida(s), permitidas 0 (bloco 4, costura 3)
    - `path: 'policies',`
    - `element: <Navigate to="/" replace={true} />,`
    - `path: 'policies/:policy',`
    - `element: <PolicyRoute />,`
    - `import PublicPageLayout from './Layouts/PublicPage';`
    - `import PolicyRoute from '~/components/Legal/PolicyRoute';`
    - `element: <PublicPageLayout />,`

- `api/server/utils/staticCache.js` — **6** perdida(s), permitidas 0 (bloco 6, costura 0)
    - `/** Tenant customization is bind-mounted, so a file dropped on the host has to`
    - `* propagate without a release — the long static cache silently defeated that.`
    - `* /assets/brand/ is deliberately excluded: it ships in the image, changes only`
    - `* with a release, and is fetched on every auth page. */`
    - `const customizationMaxAge = process.env.CUSTOMIZATION_CACHE_MAX_AGE || 300;`
    - `const customizationPath = '/assets/customization/';`

- `client/src/routes/Dashboard.tsx` — **5** perdida(s), permitidas 0 (bloco 0, costura 5)
    - `import { Navigate, useParams, useLocation } from 'react-router-dom';`
    - `import { AdminDashboard } from '~/components/Admin';`
    - `path: 'admin',`
    - `element: <AdminDashboard />,`
    - `element: <Navigate to="/d/prompts" replace={true} />,`

- `packages/data-provider/src/config.ts` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `* Set to `false` on endpoints whose SERVER-hosted tools (e.g. Maritaca's`
    - `* `web_search`) reject streaming requests with HTTP 400. When hosted`
    - `* tools are active on such an endpoint, requests are sent with`
    - `* `stream: false` (single POST; the UI receives the complete answer).`

- `packages/data-provider/src/data-service.ts` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `export function regenerateTitle(`
    - `payload: m.TRegenerateTitleRequest,`
    - `): Promise<m.TRegenerateTitleResponse> {`
    - `return request.post(endpoints.regenerateTitle(), { arg: payload });`

- `packages/data-provider/src/file-config.ts` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `export function mergeFileConfig(`
    - `dynamic: FileConfig | z.infer<typeof fileConfigSchema> | undefined,`
    - `): FileConfig {`

- `api/server/routes/index.js` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `const adminInvites = require('./admin/invites');`
    - `adminInvites,`

- `packages/data-schemas/src/methods/index.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `toolCallValues,`
    - `toolCallValues,`

- `packages/data-schemas/src/index.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `toolCallValues,`


## Notas
- .gitignore: 13 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- api/server/controllers/agents/__tests__/callbacks.spec.js: 76 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- api/server/controllers/agents/client.js: 5 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- api/server/index.metrics.spec.js: 10 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- api/server/index.spec.js: 17 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- api/server/middleware/limiters/index.js: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- api/server/middleware/moderateText.js: 6 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- api/server/routes/__test-utils__/convos-route-mocks.js: 3 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- api/server/routes/__tests__/convos-duplicate-ratelimit.spec.js: 3 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- api/server/routes/convos.js: 11 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- api/utils/tokens.spec.js: 3 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/common/types.ts: 6 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Agents/tests/AgentCard.spec.tsx: 3 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Auth/AuthLayout.tsx: 2 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Auth/Footer.tsx: 48 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Auth/Login.tsx: 2 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Auth/__tests__/Registration.spec.tsx: 4 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Bookmarks/BookmarkItem.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Chat/ExportAndShareMenu.tsx: 9 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Chat/Input/BadgeRow.tsx: 9 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Chat/Input/Files/FileContainer.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Chat/Input/Files/__tests__/FileContainer.spec.tsx: 7 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Chat/Menus/BookmarkMenu.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Chat/Menus/UI/MenuItem.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Chat/Messages/Feedback.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Chat/TemporaryChat.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Endpoints/MessageEndpointIcon.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Endpoints/MinimalIcon.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Endpoints/URLIcon.tsx: 11 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Files/FileList/FileListItem2.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Files/FilesListView.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Input/ModelSelect/MultiSelectPop.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Input/ModelSelect/SelectDropDownPop.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Plugins/Store/PluginPagination.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Prompts/buttons/CreatePromptButton.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/Prompts/layouts/InlinePromptsView.tsx: 15 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/SidePanel/Agents/Advanced/AgentChain.tsx: 3 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/SidePanel/Builder/Images.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/SidePanel/Memories/MemoryPanel.tsx: 3 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/components/ui/TermsAndConditionsModal.tsx: 37 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/hooks/Files/useClientResize.ts: 4 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/hooks/Input/useSpeechToTextExternal.ts: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/hooks/Messages/useCopyToClipboard.ts: 5 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/hooks/Messages/useMessageActions.tsx: 5 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/mobile.css: 46 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/store/settings.ts: 3 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/style.css: 88 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/utils/index.ts: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/utils/messages.ts: 3 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/src/utils/tokens.spec.ts: 8 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- client/tailwind.config.cjs: 5 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- config/delete-user.js: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- config/helpers.js: 4 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- packages/api/src/agents/index.ts: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- packages/api/src/endpoints/openai/llm.spec.ts: 31 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- packages/api/src/files/encode/utils.ts: 4 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- packages/api/src/prompts/index.ts: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- packages/api/src/stream/interfaces/IJobStore.ts: 4 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- packages/client/src/components/DropdownPopup.tsx: 17 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- packages/client/src/theme/types/index.ts: 15 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- packages/client/src/theme/utils/applyTheme.ts: 4 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- packages/data-provider/src/messages.ts: 18 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- packages/data-provider/src/request.ts: 3 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- packages/data-provider/src/types/mutations.ts: 4 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- packages/data-schemas/jest.config.mjs: 3 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- packages/data-schemas/src/methods/convoStructure.spec.ts: 5 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.
- packages/data-schemas/src/methods/test-helpers.ts: 27 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: cada entrada vira correcao ou motivo real antes da proxima travessia.

**VERMELHO — resolver acima antes de fechar a travessia.**
