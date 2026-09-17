# fork-audit — 2026-09-17T18:21:16.546Z

- base: `9e74cc0e57b395926122bd4062c1fcedc48ed465` · target: `8d463f44f`
- pre-merge: `a9994b049` · post-merge: `HEAD`
- escopo: `manifest` — 304 arquivo(s) conferidos, **312 fora do escopo** (o fork os customizou, o upstream não os tocou; rode com `--escopo total` para incluí-los)

## Tier A — contratos violados: 0

## Tier B — perda de conteúdo do fork: 28 arquivo(s) (301 conferidos)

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

- `api/server/controllers/agents/__tests__/callbacks.spec.js` — **76** perdida(s), permitidas 0 (bloco 76, costura 0)
    - `describe('extractSearchCost', () => {`
    - `const { extractSearchCost } = require('../callbacks');`
    - `it('OpenRouter: delta entre cost e upstream_inference_cost, em créditos', () => {`
    - `const meta = {`
    - `usage: {`
    - `cost: 0.007047684,`
    - `cost_details: { upstream_inference_cost: 0.000047684 },`
    - `prompt_tokens: 2326,`
    - _… e mais 68_

- `client/src/components/Auth/Footer.tsx` — **48** perdida(s), permitidas 0 (bloco 48, costura 0)
    - `import * as Ariakit from '@ariakit/react';`
    - `import { useState, useContext } from 'react';`
    - `import { Menu, Sun, Moon, Monitor } from 'lucide-react';`
    - `import { DropdownPopup, ThemeContext } from '@librechat/client';`
    - `import type { MenuItemProps } from '~/common';`
    - `import { useLocalize, usePolicyLinks } from '~/hooks';`
    - `import { cn } from '~/utils';`
    - `const themeOptions = [`
    - _… e mais 40_

- `packages/api/src/endpoints/openai/llm.spec.ts` — **31** perdida(s), permitidas 0 (bloco 30, costura 1)
    - `const samplingRejectedModels = ['gpt-5.6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra'];`
    - `it.each([...samplingRejectedModels, 'GPT-5.6-Luna'])(`
    - `'should exclude sampling parameters for gpt-5.6 model: %s',`
    - `const samplingAcceptedModels = ['gpt-5.1', 'gpt-5.4-mini', 'gpt-5-chat'];`
    - `it.each(samplingAcceptedModels)(`
    - `'should keep sampling parameters for versioned model: %s',`
    - `/** Maritaca's /responses runs the search but returns no billing/citation`
    - `*  evidence (annotations:[], tool_execution_details:null) — only the`
    - _… e mais 23_

- `packages/data-schemas/src/methods/test-helpers.ts` — **27** perdida(s), permitidas 0 (bloco 27, costura 0)
    - `* Finds the LONGEST matching key in a tokens/values map by substring match,`
    - `* scanning in reverse so the last-defined key wins a same-length tie and an`
    - `* exact-length match returns at once.`
    - `* Mirrors @librechat/api `findMatchingPattern` (packages/api/src/utils/tokens.ts)`
    - `* — the function production injects into `createTxMethods` — in everything but`
    - `* the miss value: the real one returns `null`, this one `undefined`, because`
    - `* that is what the `TxDeps` seam is typed to accept. tx.ts tests both results`
    - `* for truthiness only (`if (matchedKey)`), so no lookup can tell them apart;`
    - _… e mais 19_

- `api/server/index.spec.js` — **17** perdida(s), permitidas 0 (bloco 17, costura 0)
    - `// Self-hosted runners compartilham /tmp entre jobs paralelos na mesma`
    - `// máquina: raiz única por processo, senão dois jobs de API pisam um no outro`
    - `// (EACCES em index.html — visto nos 3 runners org, 13/09).`
    - `const mockTmpRoot = require('fs').mkdtempSync(`
    - `require('path').join(require('os').tmpdir(), 'lc-spec-'),`
    - `const mockTmpPaths = {`
    - `uploads: mockTmpRoot,`
    - `dist: require('path').join(mockTmpRoot, 'dist'),`
    - _… e mais 9_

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

- `api/server/index.metrics.spec.js` — **10** perdida(s), permitidas 0 (bloco 10, costura 0)
    - `// Self-hosted runners compartilham /tmp entre jobs paralelos na mesma`
    - `// máquina: raiz única por processo, senão dois jobs de API pisam um no outro`
    - `// (EACCES em index.html — visto nos 3 runners org, 13/09).`
    - `const mockTmpRoot = require('fs').mkdtempSync(`
    - `require('path').join(require('os').tmpdir(), 'lc-spec-'),`
    - `const mockTmpPaths = {`
    - `uploads: mockTmpRoot,`
    - `dist: require('path').join(mockTmpRoot, 'dist'),`
    - _… e mais 2_

- `Dockerfile.multi` — **8** perdida(s), permitidas 0 (bloco 8, costura 0)
    - `# O gate confere o sw.js do `build:ci` (NODE_ENV=development, sw.js expandido);`
    - `# ESTE é o build que vai ao ar (NODE_ENV=production, terser, sw.js minificado).`
    - `# Conferir só o primeiro deixava passar qualquer divergência que existisse`
    - `# apenas no caminho de produção — e é justamente o artefato de produção que`
    - `# ficou meses com um service worker que não instalava. O script não tem`
    - `# dependência alguma além de fs/path, então roda com o node do estágio.`
    - `COPY config/check-sw-invariants.js /app/config/check-sw-invariants.js`
    - `RUN node /app/config/check-sw-invariants.js /app/client/dist`

- `client/src/utils/tokens.spec.ts` — **8** perdida(s), permitidas 0 (bloco 8, costura 0)
    - `// Locale-stable: o fork serve pt-BR e o CI roda em runner brasileiro — o`
    - `// Intl segue o locale do ambiente e as expectativas literais do upstream`
    - `// ('$0.00') quebram sem defeito. digits() compara só o que é invariante.`
    - `const digits = (s: string) => s.replace(/,/g, '.').replace(/[^\d.<>]/g, '');`
    - `expect(digits(formatCost(0))).toBe('0.00');`
    - `expect(digits(formatCost(0.004))).toBe('<0.01');`
    - `expect(digits(formatCost(0.0523))).toBe('0.0523');`
    - `expect(digits(formatCost(1.234))).toBe('1.23');`

- `api/server/index.js` — **7** perdida(s), permitidas 0 (bloco 6, costura 1)
    - `app.get('/health', (_req, res) => {`
    - `// 200 incondicional bootava "saudável" sem config nenhuma carregada —`
    - `// o Docker via verde e o tenant via tela branca. Agora o /readyz decide.`
    - `// 0.8.7: o asset-404 virou `createSpaFallback` no upstream (a semântica`
    - `// nasceu aqui no fork — /assets|locales + extensão — e subiu como regex`
    - `// de extensão, mais ampla). Arquitetura deles adotada.`
    - `app.use('/api/admin/invites', routes.adminInvites);`

- `client/src/components/Chat/Input/Files/__tests__/FileContainer.spec.tsx` — **7** perdida(s), permitidas 0 (bloco 6, costura 1)
    - `<RecoilRoot>`
    - `<FileContainer file={baseFile({ filename: 'report-abc123.pdf' })} />`
    - `</RecoilRoot>,`
    - `<RecoilRoot>`
    - `<FileContainer file={{ file_id: 'noname' } as Partial<TFile>} />`
    - `</RecoilRoot>,`
    - `import { RecoilRoot } from 'recoil';`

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

- `packages/data-schemas/src/methods/convoStructure.spec.ts` — **5** perdida(s), permitidas 0 (bloco 5, costura 0)
    - `// The tree survives timestamps that contradict the chain: a root is a`
    - `// message whose parent is ABSENT, not one whose parent the sort happened`
    - `// to place after it. The first version of this test asserted the folding`
    - `// (tree.length > 1, "indicating corruption") as if it were the contract —`
    - `// it was the bug, characterized.`

- `client/src/components/Auth/__tests__/Registration.spec.tsx` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `expect(alerts).toHaveLength(5);`
    - `// Sem theme-toggle no registro — identidade do fork (bb12ddfac, footer menu`
    - `// + banner estável). O spec do upstream conta o toggle como alerts[0]; o`
    - `// merge 0.8.6 trouxe essa versão, que indexa alerts[5] num array de 5.`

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

- `api/server/routes/__test-utils__/convos-route-mocks.js` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `createTitleLimiters: jest.fn(() => ({`
    - `titleIpLimiter: (req, res, next) => next(),`
    - `titleUserLimiter: (req, res, next) => next(),`

- `api/server/routes/__tests__/convos-duplicate-ratelimit.spec.js` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `createTitleLimiters: jest.fn(() => ({`
    - `titleIpLimiter: (req, res, next) => next(),`
    - `titleUserLimiter: (req, res, next) => next(),`

- `api/utils/tokens.spec.js` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `// 0.8.7: 'gpt-5.3-chat-latest' virou chave EXATA no mapa (saída precoce`
    - `// com ~5 includes) e quebrava a premissa; usa um nome sem chave exata.`
    - `findMatchingPattern('gpt-5.3-some-variant', openAIMap);`

- `client/src/components/Agents/tests/AgentCard.spec.tsx` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `// Check for Sparkle icon presence by looking for the svg with lucide-sparkle class`
    - `const sparkleIcon = document.querySelector('.lucide-sparkle');`
    - `expect(sparkleIcon).toBeInTheDocument();`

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
- .gitignore: 13 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- api/server/controllers/agents/client.js: 5 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- api/server/middleware/limiters/index.js: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- api/server/middleware/moderateText.js: 6 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- api/server/routes/convos.js: 11 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/common/types.ts: 6 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Auth/AuthLayout.tsx: 2 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Auth/Login.tsx: 2 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Bookmarks/BookmarkItem.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Chat/ExportAndShareMenu.tsx: 9 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Chat/Input/BadgeRow.tsx: 9 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Chat/Input/Files/FileContainer.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Chat/Menus/BookmarkMenu.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Chat/Menus/UI/MenuItem.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Chat/Messages/Feedback.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Chat/TemporaryChat.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Endpoints/MessageEndpointIcon.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Endpoints/MinimalIcon.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Endpoints/URLIcon.tsx: 11 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Files/FileList/FileListItem2.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Files/FilesListView.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Input/ModelSelect/MultiSelectPop.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Input/ModelSelect/SelectDropDownPop.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Plugins/Store/PluginPagination.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Prompts/buttons/CreatePromptButton.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/Prompts/layouts/InlinePromptsView.tsx: 15 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/SidePanel/Agents/Advanced/AgentChain.tsx: 3 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/SidePanel/Builder/Images.tsx: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/SidePanel/Memories/MemoryPanel.tsx: 3 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/components/ui/TermsAndConditionsModal.tsx: 37 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/hooks/Files/useClientResize.ts: 4 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/hooks/Input/useSpeechToTextExternal.ts: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/hooks/Messages/useCopyToClipboard.ts: 5 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/hooks/Messages/useMessageActions.tsx: 5 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/mobile.css: 46 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/store/settings.ts: 3 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/style.css: 88 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/utils/index.ts: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/src/utils/messages.ts: 3 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- client/tailwind.config.cjs: 5 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- config/delete-user.js: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- config/helpers.js: 4 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- packages/api/src/agents/index.ts: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- packages/api/src/files/encode/utils.ts: 4 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- packages/api/src/prompts/index.ts: 1 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- packages/api/src/stream/interfaces/IJobStore.ts: 4 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- packages/client/src/components/DropdownPopup.tsx: 17 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- packages/client/src/theme/types/index.ts: 15 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- packages/client/src/theme/utils/applyTheme.ts: 4 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- packages/data-provider/src/messages.ts: 18 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- packages/data-provider/src/request.ts: 3 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- packages/data-provider/src/types/mutations.ts: 4 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.
- packages/data-schemas/jest.config.mjs: 3 linha(s) perdidas DENTRO da allowlist — NAO TRIADO — semeado em 2026-09-17 ao ressuscitar o Tier B. Divida declarada: vira correcao ou motivo real antes da proxima travessia. O hash prende a anistia a ESTA perda; outra perda no mesmo arquivo volta vermelha.

**VERMELHO — resolver acima antes de fechar a travessia.**
