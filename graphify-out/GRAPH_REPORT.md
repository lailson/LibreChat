# Graph Report - /Users/lailson/projetos/CapybaraLabs/labschat/labschat  (2026-08-04)

## Corpus Check
- Large corpus: 2669 files · ~1,647,265 words. Semantic extraction will be expensive (many Claude tokens). Consider running on a subfolder.

## Summary
- 1012 nodes · 1387 edges · 93 communities (67 shown, 26 thin omitted)
- Extraction: 94% EXTRACTED · 6% INFERRED · 0% AMBIGUOUS · INFERRED: 85 edges (avg confidence: 0.76)
- Token cost: 183,189 input · 0 output

## Community Hubs (Navigation)
- Scripts npm & Entrypoints CLI
- Mapa de Customização — Tiers de Conflito
- Superfícies UI Customizadas (Chat/Canvas)
- Backend Aditivo (Canvas-Edit)
- E-mails Transacionais & Boas-vindas
- Dependências de Runtime (SDKs)
- Pipeline de Build (Turborepo)
- Moderação — Banimento & Recuperação
- CI: Setup Compartilhado & Caches
- Limpeza de Arquivos Órfãos
- Migração de Permissões de Agentes
- Pipeline de Tradução por LLM
- Metadados do Pacote labschat
- Atualização de Deploy (Docker)
- Configuração TypeScript
- Preview de Templates de E-mail
- Reinstalação Inteligente de Deps
- Cache-Bust do PWA (White-Label)
- Estorno de Erros de Precificação
- Helpers de CLI (prompts)
- Endpoints & Provedores (librechat.yaml)
- Limpeza de Imagens no GHCR
- Conexão com MongoDB
- Relatório de Custo por Usuário
- Auditoria de Erros de Preço
- Relatório de Custo × Usuário
- Stack de Deploy (deploy-compose)
- Flush de Cache (Redis/Arquivo)
- Relatório de Custo por Modelo
- Reset de Senha (individual)
- Gate de Paridade i18n (en/pt-BR)
- Crédito de Saldo
- Conferência de Correções de Preço
- Atualizador do Projeto
- Limpeza de node_modules
- Convite de Usuário (CLI)
- Toolchain ESLint (legado)
- Guard de Workflows Neutralizados
- Banimento de Usuário
- Criação de Usuários em Lote
- Exclusão de Usuários em Lote
- Compose do Upstream (referência)
- RAG & pgvector
- Reescrita de APP_TITLE em Runtime
- Criação de Usuário (individual)
- Exclusão de Usuário (individual)
- Migração de Contexto de Correção
- Definição de Saldo
- Usuários Ativos (sessões)
- Remoção de Banner
- Exclusão de Arquivos por Contexto
- Exclusão de Arquivos Antigos
- Listagem de Saldos
- Listagem de Usuários
- Resync do Meilisearch
- Reset de Aceite de Termos
- Páginas de Política (LGPD)
- Parada do Backend
- Teste de Setup em Subdiretório
- Diff de Chaves de Tradução
- Prompts de Tradução
- Comparação de Chaves i18n
- Uploads, Arquivos & Saldo
- MCP & Allowlists Anti-SSRF
- Branding por Tenant (White-Label)
- Dep: axe-core/playwright
- Dep: caniuse-lite
- Script prepare.js
- Dep: cross-env
- Dep: eslint/compat
- Dep: eslint/eslintrc
- Dep: eslint-import-resolver-ts
- Dep: eslint-plugin-i18next
- Dep: eslint-plugin-import
- Dep: eslint-plugin-jest
- Dep: eslint-plugin-jsx-a11y
- Dep: eslint-plugin-prettier
- Dep: eslint-plugin-react
- Dep: eslint-plugin-react-hooks
- Dep: simple-import-sort
- Dep: globals
- Dep: husky
- Dep: jest
- Dep: lint-staged
- Dep: playwright/test
- Dep: prettier
- Dep: prettier-plugin-tailwindcss
- Dep: turbo
- Dep: types/react-virtualized
- Dep: typescript-eslint
- Sincronização de Tags (sync-tags.sh)

## God Nodes (most connected - your core abstractions)
1. `scripts` - 92 edges
2. `silentExit()` - 40 edges
3. `KEEP OURS (Resolution Legend)` - 31 edges
4. `LibreChat Repo Agent Guide` - 26 edges
5. `askQuestion()` - 21 edges
6. `overrides` - 21 edges
7. `Merge Playbook` - 21 edges
8. `Customization Map` - 19 edges
9. `Tier 2 — Our Customization vs Upstream Tweaks (SKIN Unless Noted)` - 19 edges
10. `inputs` - 16 edges

## Surprising Connections (you probably didn't know these)
- `DRY Principles` --semantically_similar_to--> `#6 Model Selection Lives in the Composer Pill, Reusing Upstream's Selector`  [INFERRED] [semantically similar]
  AGENTS.md → .claude/skills/merge-upstream/DECISIONS.md
- `Workspace Boundaries` --semantically_similar_to--> `6. Keep Backend Additions in New Files (Already Good — Maintain)`  [INFERRED] [semantically similar]
  AGENTS.md → .claude/skills/merge-upstream/RESTRUCTURE.md
- `deploy-compose api service (LabsChat app)` --semantically_similar_to--> `docker-compose api service (upstream image)`  [INFERRED] [semantically similar]
  deploy-compose.yml → docker-compose.yml
- `rag.yml rag_api service (standalone)` --semantically_similar_to--> `deploy-compose rag_api service`  [INFERRED] [semantically similar]
  rag.yml → deploy-compose.yml
- `Translations Workflow (config/translations)` --semantically_similar_to--> `Must — en and pt-BR Key Sets Stay Identical`  [INFERRED] [semantically similar]
  config/translations/README.md → .claude/skills/merge-upstream/PLAYBOOK.md

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Human-Gated Conflict Resolution Governance Loop** — _claude_skills_merge_upstream_skill_resolution_loop, _claude_skills_merge_upstream_decisions_decisions_log, _claude_skills_merge_upstream_customization_map_customization_map, _claude_skills_merge_upstream_skill_upstream_logic_our_skin, _claude_skills_merge_upstream_skill_gating_contract, _claude_skills_merge_upstream_playbook_merge_playbook [EXTRACTED 1.00]
- **Canvas-Edit Feature (artifactsEdited) End-to-End Surface** — _claude_skills_merge_upstream_customization_map_packages_api_src_prompts_artifacts_editnote_ts, _claude_skills_merge_upstream_customization_map_api_server_controllers_agents_client_js, _claude_skills_merge_upstream_customization_map_api_server_routes_messages_js, _claude_skills_merge_upstream_customization_map_packages_data_provider_src_schemas_ts, _claude_skills_merge_upstream_customization_map_packages_data_schemas_src_schema_message_ts, _claude_skills_merge_upstream_customization_map_client_src_components_artifacts_artifactcodeeditor_tsx, _claude_skills_merge_upstream_customization_map_client_src_components_artifacts_artifacts_tsx [EXTRACTED 1.00]
- **i18n Parity Gate Flow (en/pt-BR Lockstep)** — _claude_skills_merge_upstream_customization_map_client_src_locales_en_translation_json, _claude_skills_merge_upstream_customization_map_client_src_locales_pt_br_translation_json, _claude_skills_merge_upstream_playbook_labschat_i18n_parity_gate, _claude_skills_merge_upstream_playbook_scripts_i18n_parity_js, _claude_skills_merge_upstream_decisions_i18n_auto_union_key_sets_ask_per_value_conflict, _claude_skills_merge_upstream_playbook_must_en_and_pt_br_key_sets_identical, agents_localization_rules [EXTRACTED 1.00]
- **Build-once / restore-everywhere CI fan-out** — _github_workflows_labschat_ci_setup, _github_actions_labschat_ci_setup_action_labschat_ci_setup, _github_workflows_labschat_ci_package_dist_artifact, _github_workflows_labschat_ci_node_modules_cache, _github_workflows_labschat_ci_cache_trust_model, _github_workflows_labschat_ci_build, _github_workflows_labschat_ci_test_api, _github_workflows_labschat_ci_test_packages, _github_workflows_labschat_ci_test_frontend [EXTRACTED 1.00]
- **Isolated per-client LabsChat instance stack** — deploy_compose_api, deploy_compose_client, deploy_compose_mongodb, deploy_compose_meilisearch, deploy_compose_vectordb, deploy_compose_rag_api, deploy_compose_librechat_yaml_bind, deploy_compose_customization_bind, deploy_compose_env_file_layering [EXTRACTED 1.00]
- **GHCR release, tagging and retention lifecycle** — _github_workflows_labschat_image_build_push, _github_workflows_labschat_image_ghcr_labschat_image, _github_workflows_labschat_image_tag_scheme, _github_workflows_labschat_ghcr_cleanup_delete_untagged_image_versions, _github_workflows_labschat_ghcr_cleanup_delete_old_prerelease_versions, _github_workflows_labschat_ghcr_cleanup_stable_tag_regex, _github_workflows_labschat_ghcr_cleanup_ghcr_quota [INFERRED 0.95]

## Communities (93 total, 26 thin omitted)

### Community 0 - "Scripts npm & Entrypoints CLI"
Cohesion: 0.02
Nodes (92): scripts, add-balance, b:api, b:api:dev, b:api-inspect, b:balance, b:build:api, b:build:client (+84 more)

### Community 1 - "Mapa de Customização — Tiers de Conflito"
Cohesion: 0.05
Nodes (76): api/package.json (Tier 0), bun.lock (Tier 0), Canvas/artifacts Naming Note, client/package.json (Tier 0), client/src/components/Agents/Marketplace.tsx, client/src/components/Chat/Input/ChatForm.tsx, client/src/components/Chat/Menus/Endpoints/ModelSelector.tsx, client/src/locales/en/translation.json (+68 more)

### Community 2 - "Superfícies UI Customizadas (Chat/Canvas)"
Cohesion: 0.09
Nodes (42): client/src/components/Artifacts/ArtifactCodeEditor.tsx, client/src/components/Artifacts/Artifacts.tsx, client/src/components/Chat/AddMultiConvo.tsx, client/src/components/Chat/ExportAndShareMenu.tsx, client/src/components/Chat/Footer.tsx, client/src/components/Chat/Header.tsx, client/src/components/Chat/Input/Artifacts.tsx, client/src/components/Chat/Input/AudioRecorder.tsx (+34 more)

### Community 3 - "Backend Aditivo (Canvas-Edit)"
Cohesion: 0.09
Nodes (40): ADDITIVE (Resolution Legend), api/server/controllers/agents/client.js, api/server/controllers/agents/client.test.js, api/server/routes/convos.js, api/server/routes/messages.js, Backend — Small & Additive (Never Clobber Upstream Logic), client/src/common/types.ts, client/src/utils/index.ts (+32 more)

### Community 4 - "E-mails Transacionais & Boas-vindas"
Cohesion: 0.06
Nodes (27): askSecret(), { askQuestion, askSecret, silentExit }, bcrypt, connect, fs, gracefulExit(), isTransient(), { askQuestion, askSecret, silentExit } (+19 more)

### Community 5 - "Dependências de Runtime (SDKs)"
Cohesion: 0.06
Nodes (33): ajv, @anthropic-ai/sdk, fast-xml-parser, @anthropic-ai/sdk, fast-xml-parser, @langchain/anthropic, mdast-util-gfm-autolink-literal, katex (+25 more)

### Community 6 - "Pipeline de Build (Turborepo)"
Cohesion: 0.07
Nodes (31): ^build, dist/**, index.html, librechat-data-provider#build, @librechat/data-schemas#build, package.json, package-lock.json, postcss.config.* (+23 more)

### Community 7 - "Moderação — Banimento & Recuperação"
Cohesion: 0.11
Nodes (24): { askQuestion, silentExit }, banCacheKey(), clearOneEntry(), connect, describeRemaining(), fetchKeyvEntries(), findIpBansCausedBy(), formatExpiry() (+16 more)

### Community 8 - "CI: Setup Compartilhado & Caches"
Cohesion: 0.13
Nodes (25): Download package dists step, labschat-ci-setup composite action, Restore MongoDB binary step, Restore node_modules step (restore-only), build job (client Vite build), CI cache trust model, scripts/check-neutered-workflows.js, labschat-ci workflow (+17 more)

### Community 9 - "Limpeza de Arquivos Órfãos"
Cohesion: 0.11
Nodes (18): { askQuestion, silentExit }, connect, DISK_MAP, diskToKey(), { File }, findOrphanBlobs(), findOrphanRecords(), IMAGES_ROOT (+10 more)

### Community 10 - "Migração de Permissões de Agentes"
Cohesion: 0.10
Nodes (21): deleteUserCascade(), { AccessRoleIds, ResourceType, PrincipalType }, { Agent }, connect, { ensureRequiredCollectionsExist }, { findRoleByIdentifier }, { getProjectByName }, { grantPermission } (+13 more)

### Community 11 - "Pipeline de Tradução por LLM"
Cohesion: 0.16
Nodes (16): getClient(), translateKeyPhrase(), loadEmbeddings(), storeEmbeddings(), args, baseFilePath, compareFilename, processFile() (+8 more)

### Community 12 - "Metadados do Pacote labschat"
Cohesion: 0.10
Nodes (21): author, bugs, url, description, homepage, license, name, nodemonConfig (+13 more)

### Community 13 - "Atualização de Deploy (Docker)"
Cohesion: 0.12
Nodes (15): { execSync }, { isDockerRunning, silentExit }, shouldRebase, validateDockerRunning(), isDockerRunning(), silentExit(), { askQuestion, silentExit }, bcrypt (+7 more)

### Community 14 - "Configuração TypeScript"
Cohesion: 0.12
Nodes (15): compilerOptions, baseUrl, esModuleInterop, lib, module, moduleResolution, noImplicitAny, outDir (+7 more)

### Community 15 - "Preview de Templates de E-mail"
Cohesion: 0.13
Nodes (12): fixtures, fs, handlebars, inviteBase, OUT_DIR, passwordResetBase, path, requestResetBase (+4 more)

### Community 16 - "Reinstalação Inteligente de Deps"
Cohesion: 0.18
Nodes (14): checkDeps(), cleanTurboCache(), crypto, DEPS_HASH_MARKER, exec(), { execSync }, flags, fs (+6 more)

### Community 17 - "Cache-Bust do PWA (White-Label)"
Cohesion: 0.23
Nodes (13): crypto, DEFAULT_DIST_DIR, fs, hashFileBytes(), hashIconBytes(), log(), patchIndexHtml(), patchManifest() (+5 more)

### Community 18 - "Estorno de Erros de Precificação"
Cohesion: 0.14
Nodes (9): connect, { createTransaction }, { getAppConfig }, { getBalanceConfig }, { getValueKey, getMultiplier }, mongoose, path, { silentExit } (+1 more)

### Community 19 - "Helpers de CLI (prompts)"
Cohesion: 0.17
Nodes (11): askMultiLineQuestion(), { execSync }, fs, path, readline, { askQuestion, askMultiLineQuestion, silentExit }, { Banner }, connect (+3 more)

### Community 20 - "Endpoints & Provedores (librechat.yaml)"
Cohesion: 0.22
Nodes (13): anthropic endpoint with Vertex AI config, assistants endpoint block, bedrock endpoint block, endpoints block, endpoints.custom (OpenAI-compatible provider list), Grok (xAI) custom endpoint, groq custom endpoint, Helicone AI-gateway custom endpoint (+5 more)

### Community 21 - "Limpeza de Imagens no GHCR"
Cohesion: 0.20
Nodes (12): cleanup job (prune untagged + old prerelease versions), Delete old prerelease versions pass, Delete untagged image versions pass, Free-org 500 MB private package quota, labschat-ghcr-cleanup workflow, stable_re stable-tag guard regex, build-push job (Build & push to GHCR), Dockerfile.multi api-build target (+4 more)

### Community 22 - "Conexão com MongoDB"
Cohesion: 0.17
Nodes (9): basePath, { connectDb }, moduleAlias, path, connect, mongoose, path, { silentExit } (+1 more)

### Community 23 - "Relatório de Custo por Usuário"
Cohesion: 0.18
Nodes (8): connect, { getValueKey, getMultiplier }, mongoose, path, printSection(), sep(), { silentExit }, { Transaction, User, Conversation }

### Community 24 - "Auditoria de Erros de Preço"
Cohesion: 0.20
Nodes (8): connect, { getValueKey, getMultiplier }, mongoose, path, printSection(), sep(), { silentExit }, { Transaction, User }

### Community 25 - "Relatório de Custo × Usuário"
Cohesion: 0.18
Nodes (7): connect, DAYS, { getMultiplier, getCacheMultiplier }, mongoose, path, { silentExit }, { Transaction, User }

### Community 26 - "Stack de Deploy (deploy-compose)"
Cohesion: 0.18
Nodes (11): deploy-compose api service (LabsChat app), deploy-compose client service (nginx reverse proxy), data-node bind mount (MongoDB data), .env + optional .env.override layering, logs bind mount (/app/api/logs), meili_data_v1.12 bind mount (Meilisearch index), deploy-compose meilisearch service, deploy-compose mongodb service (+3 more)

### Community 27 - "Flush de Cache (Redis/Arquivo)"
Cohesion: 0.36
Nodes (9): flushFileCache(), flushRedisCache(), fs, getRedisCA(), isEnabled(), main(), path, restartRecommendation() (+1 more)

### Community 28 - "Relatório de Custo por Modelo"
Cohesion: 0.20
Nodes (6): connect, DAYS, mongoose, path, { silentExit }, { Transaction, Balance, User }

### Community 29 - "Reset de Senha (individual)"
Cohesion: 0.24
Nodes (9): bcrypt, connect, mongoose, path, question(), readline, resetPassword(), rl (+1 more)

### Community 30 - "Gate de Paridade i18n (en/pt-BR)"
Cohesion: 0.22
Nodes (9): EN, extraInPt, flatten(), fs, load(), missingInPt, path, PT (+1 more)

### Community 31 - "Crédito de Saldo"
Cohesion: 0.22
Nodes (8): { askQuestion, silentExit }, connect, { createTransaction }, { getAppConfig }, { getBalanceConfig }, mongoose, path, { User }

### Community 32 - "Conferência de Correções de Preço"
Cohesion: 0.22
Nodes (5): connect, mongoose, path, { silentExit }, { Transaction }

### Community 33 - "Atualizador do Projeto"
Cohesion: 0.25
Nodes (8): askQuestion(), { askQuestion, isDockerRunning, deleteNodeModules, silentExit }, config, directories, { execSync }, path, rootDir, updateConfigWithWizard()

### Community 34 - "Limpeza de node_modules"
Cohesion: 0.22
Nodes (8): deleteNodeModules(), { deleteNodeModules }, directories, { execSync }, fs, packageLockPath, path, rootDir

### Community 35 - "Convite de Usuário (CLI)"
Cohesion: 0.22
Nodes (8): { askQuestion, silentExit }, { checkEmailConfig }, connect, { createInvite }, mongoose, path, { sendEmail }, { User }

### Community 36 - "Toolchain ESLint (legado)"
Cohesion: 0.22
Nodes (9): elliptic, eslint, eslint-config-prettier, @eslint/js, devDependencies, elliptic, eslint, eslint-config-prettier (+1 more)

### Community 37 - "Guard de Workflows Neutralizados"
Cohesion: 0.25
Nodes (7): all, fs, isTopLevelKey(), path, triggerKeysOf(), violations, WORKFLOWS_DIR

### Community 38 - "Banimento de Usuário"
Cohesion: 0.25
Nodes (7): { askQuestion, silentExit }, banViolation, connect, mongoose, path, { User }, { ViolationTypes }

### Community 39 - "Criação de Usuários em Lote"
Cohesion: 0.25
Nodes (7): connect, fs, mongoose, path, { registerUser }, { silentExit }, { User }

### Community 40 - "Exclusão de Usuários em Lote"
Cohesion: 0.25
Nodes (7): { askQuestion, silentExit }, connect, fs, gracefulExit(), {
  Key,
  User,
  File,
  Agent,
  Token,
  Group,
  Action,
  Preset,
  Prompt,
  Balance,
  Message,
  Session,
  AclEntry,
  ToolCall,
  Assistant,
  MCPServer,
  SharedLink,
  PluginAuth,
  MemoryEntry,
  PromptGroup,
  AgentApiKey,
  Transaction,
  Conversation,
  ConversationTag,
}, mongoose, path

### Community 41 - "Compose do Upstream (referência)"
Cohesion: 0.25
Nodes (8): librechat.yaml bind mount (per-tenant app config), docker-compose api service (upstream image), .env bind mount (/app/.env), docker-compose images bind mount, docker-compose logs bind mount (/app/logs), docker-compose meilisearch service, docker-compose mongodb service, docker-compose uploads bind mount

### Community 42 - "RAG & pgvector"
Cohesion: 0.29
Nodes (8): pgdata2 named volume (pgvector data), deploy-compose rag_api service, deploy-compose vectordb service (pgvector), docker-compose pgdata2 named volume, docker-compose rag_api service, docker-compose vectordb service, rag.yml rag_api service (standalone), rag.yml vectordb service (standalone)

### Community 43 - "Reescrita de APP_TITLE em Runtime"
Cohesion: 0.33
Nodes (6): DEFAULT_MANIFEST_PATH, fs, logger, patchManifest(), path, run()

### Community 44 - "Criação de Usuário (individual)"
Cohesion: 0.29
Nodes (6): { askQuestion, silentExit }, connect, mongoose, path, { registerUser }, { User }

### Community 45 - "Exclusão de Usuário (individual)"
Cohesion: 0.29
Nodes (6): { askQuestion, silentExit }, connect, gracefulExit(), {
  Key,
  User,
  File,
  Agent,
  Token,
  Group,
  Action,
  Preset,
  Prompt,
  Balance,
  Message,
  Session,
  AclEntry,
  ToolCall,
  Assistant,
  MCPServer,
  SharedLink,
  PluginAuth,
  MemoryEntry,
  PromptGroup,
  AgentApiKey,
  Transaction,
  Conversation,
  ConversationTag,
}, mongoose, path

### Community 46 - "Migração de Contexto de Correção"
Cohesion: 0.29
Nodes (5): connect, mongoose, path, { silentExit }, { Transaction }

### Community 47 - "Definição de Saldo"
Cohesion: 0.29
Nodes (6): { askQuestion, silentExit }, connect, { getBalanceConfig }, mongoose, path, { User, Balance }

### Community 48 - "Usuários Ativos (sessões)"
Cohesion: 0.33
Nodes (5): connect, mongoose, path, { Session, User }, { silentExit }

### Community 49 - "Remoção de Banner"
Cohesion: 0.33
Nodes (5): { askQuestion, silentExit }, { Banner }, connect, mongoose, path

### Community 50 - "Exclusão de Arquivos por Contexto"
Cohesion: 0.33
Nodes (5): { askQuestion, silentExit }, connect, { File }, mongoose, path

### Community 51 - "Exclusão de Arquivos Antigos"
Cohesion: 0.33
Nodes (5): { askQuestion, silentExit }, connect, { File }, mongoose, path

### Community 52 - "Listagem de Saldos"
Cohesion: 0.33
Nodes (5): connect, mongoose, path, { silentExit }, { User, Balance }

### Community 53 - "Listagem de Usuários"
Cohesion: 0.40
Nodes (5): connect, listUsers(), mongoose, path, { User }

### Community 54 - "Resync do Meilisearch"
Cohesion: 0.33
Nodes (5): { askQuestion, silentExit }, { batchResetMeiliFlags }, connect, mongoose, path

### Community 55 - "Reset de Aceite de Termos"
Cohesion: 0.33
Nodes (5): { askQuestion, silentExit }, connect, mongoose, path, { User }

### Community 56 - "Páginas de Política (LGPD)"
Cohesion: 0.47
Nodes (6): cookiesPolicy block (in-app page only), interface configuration block, Policy page shape (external vs in-app pageContent), privacyPolicy block, speech block (tts / stt), termsOfService block (with acceptance modal)

### Community 57 - "Parada do Backend"
Cohesion: 0.50
Nodes (4): { exec }, execAsync, main(), { promisify }

### Community 58 - "Teste de Setup em Subdiretório"
Cohesion: 0.70
Nodes (4): test-subdirectory-setup.sh script, start(), stop(), write_nginx_conf()

### Community 59 - "Diff de Chaves de Tradução"
Cohesion: 0.60
Nodes (4): diff(), LOCALES_DIR, main(), readKeys()

### Community 60 - "Prompts de Tradução"
Cohesion: 0.70
Nodes (4): createPromptsForTranslations(), ensureDirectoryExists(), generateMarkdownFromObject(), generatePromptForFile()

### Community 61 - "Comparação de Chaves i18n"
Cohesion: 0.60
Nodes (4): baseFilePath, compareKeys(), main(), readKeysFromFile()

### Community 62 - "Uploads, Arquivos & Saldo"
Cohesion: 0.40
Nodes (5): uploads bind mount (/app/uploads), balance / transactions settings, fileConfig block (per-endpoint upload limits), fileStrategies (granular storage backends), rateLimits block (uploads, conversation imports)

### Community 63 - "MCP & Allowlists Anti-SSRF"
Cohesion: 0.40
Nodes (5): actions.allowedDomains (Agent Actions SSRF allowlist), agents endpoint block, mcpServers block (stdio/sse server definitions), mcpSettings.allowedDomains (remote MCP SSRF allowlist), memory block (user memories)

### Community 64 - "Branding por Tenant (White-Label)"
Cohesion: 0.67
Nodes (4): VITE_APP_TITLE=LabsChat build arg, customization bind mount (per-tenant branding assets), images bind mount (/app/client/public/images), customWelcome message

## Ambiguous Edges - Review These
- `Must — Use ox (oxlint/oxfmt), Not eslint/prettier` → `Formatting Rule`  [AMBIGUOUS]
  AGENTS.md · relation: conceptually_related_to
- `Must — Port Upstream Lint/Format Config Into Ours` → `Type Safety Rules`  [AMBIGUOUS]
  AGENTS.md · relation: conceptually_related_to
- `Frontend Localization Rules` → `client/src/localization/languages`  [AMBIGUOUS]
  config/translations/README.md · relation: conceptually_related_to
- `deploy-compose api service (LabsChat app)` → `mcpSettings.allowedDomains (remote MCP SSRF allowlist)`  [AMBIGUOUS]
  librechat.example.yaml · relation: conceptually_related_to
- `deploy-compose api service (LabsChat app)` → `registration block (socialLogins, allowedDomains)`  [AMBIGUOUS]
  librechat.example.yaml · relation: conceptually_related_to

## Knowledge Gaps
- **505 isolated node(s):** `path`, `mongoose`, `{ silentExit }`, `{ Session, User }`, `connect` (+500 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **26 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **What is the exact relationship between `Must — Use ox (oxlint/oxfmt), Not eslint/prettier` and `Formatting Rule`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._
- **What is the exact relationship between `Must — Port Upstream Lint/Format Config Into Ours` and `Type Safety Rules`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._
- **What is the exact relationship between `Frontend Localization Rules` and `client/src/localization/languages`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._
- **What is the exact relationship between `deploy-compose api service (LabsChat app)` and `mcpSettings.allowedDomains (remote MCP SSRF allowlist)`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._
- **What is the exact relationship between `deploy-compose api service (LabsChat app)` and `registration block (socialLogins, allowedDomains)`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._
- **Why does `silentExit()` connect `Atualização de Deploy (Docker)` to `E-mails Transacionais & Boas-vindas`, `Moderação — Banimento & Recuperação`, `Limpeza de Arquivos Órfãos`, `Estorno de Erros de Precificação`, `Helpers de CLI (prompts)`, `Conexão com MongoDB`, `Relatório de Custo por Usuário`, `Auditoria de Erros de Preço`, `Relatório de Custo × Usuário`, `Relatório de Custo por Modelo`, `Crédito de Saldo`, `Conferência de Correções de Preço`, `Atualizador do Projeto`, `Convite de Usuário (CLI)`, `Banimento de Usuário`, `Criação de Usuários em Lote`, `Exclusão de Usuários em Lote`, `Criação de Usuário (individual)`, `Exclusão de Usuário (individual)`, `Migração de Contexto de Correção`, `Definição de Saldo`, `Usuários Ativos (sessões)`, `Remoção de Banner`, `Exclusão de Arquivos por Contexto`, `Exclusão de Arquivos Antigos`, `Listagem de Saldos`, `Resync do Meilisearch`, `Reset de Aceite de Termos`?**
  _High betweenness centrality (0.032) - this node is a cross-community bridge._
- **Why does `scripts` connect `Scripts npm & Entrypoints CLI` to `Metadados do Pacote labschat`?**
  _High betweenness centrality (0.022) - this node is a cross-community bridge._