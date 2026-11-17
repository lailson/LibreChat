# Auditoria por tenant — rascunho parcial

Base principal inspecionada: TheCapybaraLabs/labschat `main` em `276dbf44a`; a migração de ofertas incorporada em `e1efe3aef` está coberta na linha específica abaixo. A cobertura do briefing ainda não está concluída; este rascunho não demonstra segurança para colocação de tenants no mesmo host. Não é a tabela final solicitada.

| Módulo | Veredito | Evidência |
|---|---|---|
| `api/server/experimental.js` — reentradas | UPSTREAM IDÊNTICO nas reentradas | `git diff e8f3be086 e1efe3aef -- api/server/experimental.js` mostra apenas a rota `/api/juris`; a auditoria de boot de papéis e categorias é reportada separadamente. |
| `packages/api/src/middleware/tenant.ts` | FORMATAÇÃO APENAS | O diff entre `e8f3be086` e `e1efe3aef` muda somente indentação; o comportamento é upstream e está fora do escopo. |
| `packages/data-schemas/src/index.ts` | EXPORTAÇÕES | O diff entre `e8f3be086` e `e1efe3aef` acrescenta exportações, sem alterar o contexto; os métodos próprios de saldo e a migração de ofertas estão em suas respectivas linhas. |
| Timeouts de regeneração de título e proxy Juris | TIMEOUT DE REQUISIÇÃO | `api/server/controllers/agents/regenerateTitle.js:136` aborta geração; `packages/api/src/juris/proxy.ts:359` aborta transferência. Os callbacks não leem nem escrevem banco; inspeção do diff próprio. |
| Espera de retry de ajuste de saldo | TIMEOUT DE ESPERA | `packages/data-schemas/src/methods/adminBalanceOperation.ts:758` apenas resolve uma promessa; as operações de saldo e sweep têm linha própria. |
| OCR na ingestão — persistência | TENANT-AWARE no caso testado | `api/server/services/Files/process.spec.js`: upload com mesmo `file_id` em A/B grava textos separados usando Mongo real e contexto de tenant, em ambos os modos; extração OCR, armazenamento físico e vínculo ao agente são simulados. A entrada e demais reentradas ainda exigem verificação. |
| Finalização assíncrona de prévia — escrita de falha | TENANT-AWARE no caso testado | `api/server/services/Files/Code/process.spec.js`: ao iniciar no contexto de A, atualização assíncrona de falha preserva B com mesmo `file_id` e revisão, nos dois modos. As entradas que iniciam essa etapa ainda precisam de verificação. |
| Inicialização de papéis e permissões | ACHADO; correção na PR #229 | `packages/data-schemas/src/methods/role.boot-tenant.spec.ts`: boot apenas atualiza papel legado; provisionamento de A é idempotente e preserva B, em ambos os modos. `config/__tests__/ensure-tenant-roles.spec.js` executa o comando real em modo estrito. O fluxo externo de provisionamento ainda precisa chamar o comando. |
| Boot — papéis ACL padrão | ACHADO; correção na PR #230 | `packages/data-schemas/src/methods/accessRole.tenant.spec.ts`: papéis de A/B não impedem a criação do padrão global, em ambos os modos; inicialização repetida respeita valor legado nulo. |
| Boot — capacidades globais | GLOBAL INTENCIONAL, OK no caso testado | `packages/data-schemas/src/methods/systemGrant.spec.ts`: criação das capacidades globais preserva grants existentes em A e B; Mongo descartável, modos estrito e permissivo. |
| Boot — categorias de agentes | ACHADO; correção na PR #231 | `packages/data-schemas/src/methods/agentCategory.boot-tenant.spec.ts`: criação e atualização de categorias globais preservam A/B, em ambos os modos; o teste reproduz escrita em A antes da correção. |
| Recuperação de prévias no boot | GLOBAL INTENCIONAL, OK nos casos testados | `api/server/index.js:238` chama `sweepOrphanedPreviews` como sistema; `packages/data-schemas/src/methods/file.preview-tenant-audit.spec.ts` verifica pendentes antigas, recentes e prontas de A/B em ambos os modos. |
| `config/close-stuck-balance-operation.js` | GLOBAL POR IDENTIFICADOR; TENANT-AWARE no caso testado | `packages/data-schemas/src/methods/adminBalanceOperation.spec.ts`: consulta a operação como sistema e decide no seu tenant; em modo estrito, fechamento em A preserva saldo de B para mesmo usuário. |
| Pré-teste de saldo de tarefa agendada | TENANT-AWARE no caso testado | `packages/api/src/schedules/service.spec.ts`: contexto de A/B consulta saldos distintos para mesmo usuário em MongoDB descartável; configuração simulada, ambos os modos. Não cobre o disparo completo da tarefa. |
| Cobrança destacada de subagente | TENANT-AWARE no caso testado | `packages/api/src/agents/subagentThreads.spec.ts`: tarefa iniciada sem contexto da requisição reconstrói A, cobra tokens e busca e preserva saldo de B; Mongo descartável, preços e principal simulados, ambos os modos. |
| Cobrança de uso e busca hospedada | TENANT-AWARE no caso testado | `packages/api/src/agents/usage.tenant-audit.spec.ts`: cobrança em lote de tokens e busca de A preserva saldo de B e grava apenas transações de A, com mesmo usuário; Mongo descartável, ambos os modos. O teste inicia no contexto de A. |
| Cobrança e transações | TENANT-AWARE no caso testado | `packages/data-schemas/src/methods/transaction.tenant-audit.spec.ts`: débitos simples e estruturados e consulta em A preservam saldo e transação de B com mesmo usuário; Mongo descartável, ambos os modos. |
| Liberação de reserva de créditos | TENANT-AWARE no caso testado | `packages/data-schemas/src/methods/reservations.tenant-audit.spec.ts`: correção de contador em A preserva reserva e saldo de B com mesmos identificadores; Mongo descartável, ambos os modos. |
| `packages/data-schemas/scripts/freeze-fork-prices.cjs` | GLOBAL POR ARTEFATO | Gera fixture local a partir de um ref Git e não consulta dados de clientes; inspeção estática, sem executar. |
| Ajustes administrativos de saldo — decisão e sweep | TENANT-AWARE nos casos testados | `packages/data-schemas/src/methods/adminBalanceOperation.tenant-audit.spec.ts`: sweep como sistema aplica operação e transação em A e preserva saldo de B com mesmo usuário, em ambos os modos; o teste de decisão em `adminBalanceOperation.spec.ts` também preserva B. |
| Cadeias de auditoria | TENANT-AWARE no caso testado | `packages/data-schemas/src/methods/auditLog.spec.ts`: registros de A, B e plataforma iniciam cadeias independentes; teste existente executado em Mongo descartável nos dois modos. |
| Reconciliação programada — configuração | GLOBAL INTENCIONAL | `api/server/index.js:241` carrega a configuração base e `:271` agenda uma única rotina; `docs/admin-balance-operation-design.md:738` documenta essa política compartilhada e a não aplicação de overrides administrativos. |
| Reconciliação programada — processamento | GLOBAL INTENCIONAL, OK no caso testado | `packages/api/src/admin/balanceAuditSchedule.spec.ts`: com MongoDB real, reconstrói entradas de A e B nas respectivas cadeias; teste executado nos modos estrito e permissivo. A configuração do agendamento é analisada na linha anterior. |
| Administração de convites | TENANT-AWARE no caso testado | `api/server/routes/admin/__tests__/invites.tenant-audit.spec.js`: cria convite em A apesar de usuário de mesmo email em B, lista apenas A e recusa revogar convite de B; Mongo descartável e envio simulado, ambos os modos. |
| Listagem e validação de convites | TENANT-AWARE nos casos testados | `api/models/inviteUser.tenant-audit.spec.js`: listagens de A, B e legado retornam apenas suas partições, e um token de B não é aceito no contexto de A; Mongo descartável, ambos os modos. |
| Expiração de convites | GLOBAL INTENCIONAL, OK no caso testado | `packages/data-schemas/src/schema/token.ts:49` define TTL por `expiresAt`; `packages/data-schemas/src/methods/token.ttl-tenant-audit.spec.ts` verifica expiração real de A/B e preserva convites futuros nos dois modos. |
| Remoção de convites antigos | TENANT-AWARE nos casos testados | `packages/data-schemas/src/methods/token.spec.ts:1232`: preserva convite de outro tenant; cinco testes existentes executados em MongoDB descartável. |
| `config/send-welcome-emails.js` | ACHADO; correção na PR #216 | `config/__tests__/send-welcome-emails-tenant.spec.js`: seleção de A, histórico por tenant e bloqueio de entradas legadas; envio simulado, dois modos. |
| `config/send-welcome-emails-list.js` | ACHADO; correção na PR #217 | `config/__tests__/send-welcome-emails-list-tenant.spec.js`: restringe lista a usuários de A e bloqueia histórico legado ambíguo; envio simulado, dois modos. |
| `config/migrate-terms-timestamp.js` | GLOBAL INTENCIONAL, OK no caso testado | `config/__tests__/migrate-terms-timestamp-tenant.spec.js`: execução real em modo estrito atualiza registros elegíveis de A/B e preserva datas existentes e usuários sem aceite. |
| `config/cleanup-orphan-files.js` | ACHADO; correção na PR #215 | `config/__tests__/cleanup-orphan-files-tenant.spec.js`: exclusão de registros órfãos em A preserva B nos dois modos; acesso a arquivo simulado; limpeza de blobs é bloqueada até haver proteção de referências e concorrência. |
| `config/delete-old-files.js` | ACHADO; correção na PR #213 | `config/__tests__/delete-old-files-tenant.spec.js`: exclusão real de A preserva B em ambos os modos; `--delete-physical` é recusado até verificar propriedade compartilhada. |
| `config/delete-files-by-context.js` | ACHADO; correção na PR #212 | `config/__tests__/delete-files-by-context-tenant.spec.js`: exclusão real de A preserva B em ambos os modos; `--delete-physical` é recusado até verificar propriedade compartilhada. |
| `config/reset-terms.js` | ACHADO; correção na PR #211 | `config/__tests__/reset-terms-tenant.spec.js`: atualização efetiva de A preserva aceite em B nos dois modos. |
| `config/create-users.js` | ACHADO; correção na PR #210 | `config/__tests__/create-users-tenant.spec.js`: email e username iguais em B não impedem criação em A; serviço de registro simulado, dois modos. |
| `config/create-user.js` | ACHADO; correção na PR #209 | `config/__tests__/create-user-execution-tenant.spec.js`: com email e username já presentes em B, serviço real cria usuário e saldo em A e preserva B; configuração e envio simulados, ambos os modos. |
| `config/migrate-tenant-indexes.js` | GLOBAL INTENCIONAL, OK no caso testado | `packages/data-schemas/src/migrations/tenantIndexes.spec.ts:192`: após remover índice antigo, aceita mesmo email em A/B e rejeita duplicação no mesmo tenant; dois testes existentes executados em MongoDB descartável. |
| `config/migrate-shared-link-permissions.js` | ACHADO; correção na PR #225 | `config/__tests__/migrate-shared-link-permissions-tenant.spec.js`: grant inconsistente de B que referencia recurso de A não é sobrescrito; grants de A são criados nos dois modos. O teste anterior de dados consistentes não detectava esse caso. |
| `config/migrate-code-file-duplicates.js` | GLOBAL INTENCIONAL, OK no caso testado | `config/__tests__/migrate-code-file-duplicates.spec.js`: duplicatas de A são renomeadas e o mesmo nome em B permanece; teste executado nos modos estrito e permissivo. |
| `config/apply-app-title.js` | GLOBAL POR DEPLOY; limitação de branding | Modifica um único `client/dist/manifest.webmanifest` com `APP_TITLE` do processo; não resolve título individual por tenant em uma instância compartilhada. `config/__tests__/apply-app-title.spec.js` cobre o artefato, não múltiplos tenants. |
| `config/check-sw-invariants.js` e `config/pwa-bust-cache.js` | GLOBAL POR ARTEFATO | Operam sobre arquivos do build, sem consultas a dados por tenant; `check-sw-invariants.spec.js` e `pwa-bust-cache.spec.js` passaram. O isolamento de branding em instância compartilhada não é coberto. |
| `config/packages.js`, `config/smart-reinstall.js`, `config/stop-backend.js`, `config/update.js` e `config/deployed-update.js` | GLOBAL DE INFRAESTRUTURA | Alteram instalação, processos ou serviços da instância; não são operações por tenant e afetam a instância inteira. Inspeção de código; não foram executados. |
| `config/connect.js`, `config/helpers.js`, `config/jest.config.js` | SUPORTE COMPARTILHADO | Conexão, entrada/saída e configuração de testes; não selecionam tenant por si, portanto os chamadores precisam estabelecer o contexto. Inspeção de código. |
| `config/preview-emails.js` | GLOBAL POR ARTEFATO | Renderiza amostras locais usando ambiente do processo; não consulta banco nem envia mensagens. Inspeção de código; não foi executado. |
| Recuperação de ofertas de compartilhamento (adicionada em `e1efe3aef`) | TENANT-AWARE no caso testado | `packages/data-schemas/src/methods/shareOffer.spec.ts`: recuperação chamada no contexto de A cria grants apenas de A, depois B é recuperado separadamente; Mongo descartável, ambos os modos. Não há disparador de fundo conectado na base atual. |
| `config/migrate-share-offer-indexes.js` (adicionado em `e1efe3aef`) | GLOBAL INTENCIONAL, OK no caso testado | `packages/data-schemas/src/migrations/shareOfferIndexes.spec.ts`: migração de índices duas vezes preserva ofertas de A/B com recursos distintos e mesmo destinatário; Mongo descartável, ambos os modos. A unicidade usa IDs globais de recurso e destinatário. |
| `config/reset-meili-sync.js` | FORA DE ESCOPO | Opera sincronização Meilisearch, excluída explicitamente pelo briefing. Inspeção de código; não foi executado. |
| `config/verify-model-routing.js` | ACHADO; correção na PR #227 | `config/__tests__/verify-model-routing-tenant.spec.js`: mensagens e transações de B não alteram o veredito de A com IDs repetidos; multiplicadores simulados, ambos os modos. O operador escolhe o arquivo de configuração. |
| `config/flush-cache.js` | ACHADO; correção na PR #226 | `config/__tests__/flush-cache-tenant.spec.js`: Redis simulado com dois prefixos mostra que apenas o selecionado é removido; sem prefixo falha antes da conexão. Permanece operação global entre tenants que compartilham prefixo e cache em arquivo. |
| `config/migrate-prompt-permissions.js` | ACHADO; correção na PR #223 | `config/__tests__/migrate-prompt-permissions-tenant.spec.js`: apenas A é processado e projeto de B é ignorado; serviço de grants simulado, nos dois modos. |
| `config/migrate-agent-permissions.js` | ACHADO; correção na PR #224 | `config/__tests__/migrate-agent-permissions-tenant.spec.js`: apenas A é processado e projeto de B é ignorado; serviço de grants simulado, nos dois modos. |
| `config/migrate-orphaned-agent-files.js` | ACHADO; correção na PR #222 | `config/__tests__/migrate-orphaned-agent-files-tenant.spec.js`: arquivo existente somente em B não preserva referência órfã de A; referência de B permanece, nos dois modos. |
| `config/create-error-convo.js` | ACHADO; correção na PR #221 | `config/__tests__/create-error-convo-tenant.spec.js`: usuário, conversa e mensagens de A com B no mesmo banco, ambos os modos; catálogo recebeu caso `TITLE_LIMIT` para permitir execução. |
| `config/update-banner.js` | ACHADO; correção na PR #219 | `config/__tests__/update-banner-tenant.spec.js`: atualiza ou cria banner de A preservando B, nos dois modos. |
| `config/delete-banner.js` | ACHADO; correção na PR #220 | `config/__tests__/delete-banner-tenant.spec.js`: remove banner de A preservando B, nos dois modos. |
| `config/ban-user.js` | ACHADO; correção na PR #208 | `config/__tests__/ban-user-tenant.spec.js`: com emails iguais, seleciona A; serviço de banimento simulado; ambos os modos. |
| `config/clear-ban.js` | ACHADO; correção na PR #218 | `config/__tests__/clear-ban-tenant.spec.js`: consulta com mesmo email em A e B limpa apenas a chave de A, com cache simulado nos dois modos; ações globais e por IP ficam bloqueadas até isolar o armazenamento de bans. |
| `config/set-balance.js` | ACHADO; correção na PR #188 | `config/__tests__/set-balance-tenant.spec.js`: dois usuários de mesmo email, falha sem escopo e passa em modo estrito/permissivo. |
| `config/add-balance.js` | ACHADO; correção na PR #191 | `config/__tests__/add-balance-tenant.spec.js`: saldo e transação de dois tenants; falha sem escopo e passa em ambos os modos. |
| `config/invite-user.js` | ACHADO; correção na PR #190 | `config/__tests__/invite-user-tenant.spec.js`: usuário e token em B, convite em A; falha sem escopo e passa em ambos os modos. |
| `config/delete-user.js` | ACHADO; correção na PR #193 | `config/__tests__/delete-user-execution-tenant.spec.js`: com emails iguais, a exclusão real em Mongo descartável remove usuário, saldo e transação de A e preserva B, em ambos os modos; coordenação Redis e revogação externa simuladas. |
| `config/delete-users.js` | ACHADO; correção na PR #194 | `config/__tests__/delete-users-tenant.spec.js`: exclusão efetiva em banco descartável remove usuário e saldo de A e preserva B, em ambos os modos. |
| `config/reset-password.js` | ACHADO; correção na PR #195 | `config/__tests__/reset-password-tenant.spec.js`: senha e cache de A alterados, B preservado, nos dois modos. |
| `config/reset-passwords.js` | ACHADO; correção na PR #196 | `config/__tests__/reset-passwords-tenant.spec.js`: `--all` limitado a A, preservando senha e cache de B. |
| `config/list-balances.js` | ACHADO; correção na PR #197 | `config/__tests__/list-balances-tenant.spec.js`: relatório expõe somente A em banco com A e B, nos dois modos. |
| `config/list-users.js` | ACHADO; correção na PR #198 | `config/__tests__/list-users-tenant.spec.js`: somente usuários de A são exibidos em banco com A e B, nos dois modos. |
| `config/active-users.js` | ACHADO; correção na PR #199 | `config/__tests__/active-users-tenant.spec.js`: agregação de sessões retorna somente A em banco com A e B, nos dois modos. |
| `config/user-stats.js` | ACHADO; correção na PR #200 | `config/__tests__/user-stats-tenant.spec.js`: usuários e contagens restritos a A mesmo com referências de B, nos dois modos. |
| `config/generate-cost-report.js` | ACHADO; correção na PR #201 | `config/__tests__/generate-cost-report-tenant.spec.js`: gastos, saldos e usuários apenas de A em banco com A e B, nos dois modos. |
| `config/generate-cost-report-by-user.js` | ACHADO; correção na PR #202 | `config/__tests__/cost-report-by-user-tenant.spec.js`: usuários e transações apenas de A em banco com A e B, nos dois modos. |
| `config/refund-pricing-errors.js` | ACHADO; correção na PR #203 | `config/__tests__/refund-pricing-tenant.spec.js`: crédito e transação apenas de A em banco com A e B, nos dois modos. |
| `config/user-cost-report.js` | ACHADO; correção na PR #204 | `config/__tests__/user-cost-report-tenant.spec.js`: usuário, transações e títulos apenas de A em banco com A e B, nos dois modos. |
| `config/migrate-pricing-correction-context.js` | ACHADO; correção na PR #205 | `config/__tests__/pricing-context-tenant.spec.js`: atualização da transação de A preserva B, nos dois modos. |
| `config/check-pricing-errors.js` | ACHADO; correção na PR #207 | `config/__tests__/pricing-errors-tenant.spec.js`: somente transações e endereços de A no relatório, com A e B nos dois modos. |
| `config/check-pricing-corrections.js` | ACHADO; correção na PR #206 | `config/__tests__/pricing-corrections-tenant.spec.js`: contagem e total apenas de A em banco com A e B, nos dois modos. |
| `packages/api/src/files/sweep.ts` e `packages/data-schemas/src/methods/file.ts` — contagem e adiamento | ACHADO; correção na PR #189 | `packages/api/src/files/sweep.tenant.spec.ts` e `packages/data-schemas/src/methods/file.spec.ts`: mesmo `file_id` em A e B, gravação somente em A; há caso legado. |
| Armazenamento físico — caminhos locais e objetos Azure/Firebase | RISCO IDENTIFICADO; propriedade ainda não comprovada | Inspeção estática: `api/server/routes/files/multer.js` usa `uploads/temp/<userId>/<nome>` por padrão; `api/server/services/Files/Local/crud.js` usa `<userId>` e nome de arquivo para gravar e validar exclusão, e `Azure/crud.js` e `Firebase/crud.js` também constroem chaves por usuário, sem prefixo de tenant. Isso não prova colisão entre usuários reais nem segurança de referências compartilhadas: falta testar colisões, leitura e exclusão concorrente entre tenants e os demais backends. As PRs #212, #213 e #215 mantêm bloqueada a exclusão física nos scripts que alteram. |
| Retenção — metadados e referências de agentes | ACHADO; correção na PR #228 | `config/__tests__/retention-file-delete-tenant.spec.js` e `packages/api/src/files/references.retention-tenant.spec.ts`: mesmo `file_id` em A, B e legado; deleção, procura de sobreviventes e remoção de referências isoladas nos dois modos. A propriedade dos arquivos físicos ainda precisa de auditoria. |
| `packages/api/src/files/sweep.ts` — configuração | ACHADO; correção na PR #192 | `packages/api/src/files/sweep.config-tenant.spec.ts`: o job passa configurações A e B distintas; falha de carregamento adia a exclusão. |

Os testes usam `mongod` descartável e dados fictícios. As alterações das PRs #189, #192 e #228 foram combinadas em árvore simulada: 34 testes de sweep e referências passaram nos dois modos, além de dois testes de metadados em modo estrito e 118 testes de processamento. Os códigos combinaram automaticamente, mas o contrato teve conflito textual e não entrou na árvore de teste; não houve merge. Typechecks completos apontaram erros preexistentes em outros trechos; CI remoto ainda precisa concluir nos heads atuais.

Ainda resta validar caminhos `runAsSystem`, reentradas e jobs, incluindo o fluxo completo de OCR, transações e cobranças; além de concluir a tabela e verificar o CI de todas as PRs. Alguns scripts de infraestrutura foram apenas inspecionados, e os demais fluxos ainda exigem teste por tenant; não foram classificados como seguros por mera leitura.

## Cobertura pendente

Os 55 arquivos JavaScript de primeiro nível de `config/` foram inventariados acima. `docs/tenant-reentry-inventory-2026-11.txt` lista 51 arquivos encontrados por busca de `runAsSystem` e `tenantStorage.run` na base; é inventário bruto e inclui código upstream; a tabela de origem abaixo distingue arquivos idênticos ao upstream. Faltam validar os caminhos de execução de jobs e OCR e testar as integrações entre as correções; as linhas de inspeção descrevem o alcance limitado da evidência.

## Censo de temporizadores do fork

A busca nas linhas adicionadas pelo fork entre `e8f3be086` e `e1efe3aef` por `setInterval`, `new Cron`, `cron.schedule`, `setTimeout` e `.schedule` encontra os jobs de ajustes e reconciliação de saldo e os três grupos de timeout acima. Este censo não cobre agendamentos sem essas formas sintáticas nem demonstra segurança de código upstream.

## Reentradas idênticas ao upstream

Salvo a atualização posterior indicada na tabela, os arquivos abaixo são idênticos entre o ancestral upstream `e8f3be086` e a base atual `e1efe3aef` (`git diff --name-only`). Estão fora do escopo de código próprio definido no briefing; a exclusão não demonstra segurança em tempo de execução. O arquivo `role.ts`, também idêntico, foi investigado por ser chamado no boot e tem achado na PR #229.

| Arquivo | Veredito |
|---|---|
| `api/server/controllers/AuthController.js` | UPSTREAM IDÊNTICO; fora do escopo |
| `api/server/controllers/agents/request.js` | UPSTREAM IDÊNTICO; fora do escopo |
| `api/server/middleware/optionalShareFileAuth.js` | UPSTREAM IDÊNTICO; fora do escopo |
| `api/server/routes/admin/auth.js` | UPSTREAM IDÊNTICO; fora do escopo |
| `api/server/routes/mcp.js` | UPSTREAM IDÊNTICO; fora do escopo |
| `api/server/routes/share.js` | UPSTREAM IDÊNTICO; fora do escopo |
| `api/server/services/MCPAuthorizationFenceRetry.js` | UPSTREAM IDÊNTICO; fora do escopo |
| `api/server/services/PermissionService.js` | UPSTREAM IDÊNTICO; fora do escopo |
| `api/server/services/Skills/sync.js` | UPSTREAM IDÊNTICO; fora do escopo |
| `api/server/utils/import/fork.js` | UPSTREAM IDÊNTICO; fora do escopo |
| `api/strategies/jwtStrategy.js` | UPSTREAM IDÊNTICO; fora do escopo |
| `api/strategies/openIdJwtStrategy.js` | UPSTREAM IDÊNTICO; fora do escopo |
| `api/strategies/openidStrategy.js` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/agents/queuedTurns.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/agents/subagentThreads.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/agents/triggers/engine.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/agents/triggers/host.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/agents/triggers/service.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/app/permissions.ts` | CUSTOMIZADO após a auditoria: PR #267 / #458 remove a correção recorrente do default Zod de USER `MCP_SERVERS.CREATE`; preserva a escolha persistida sem YAML explícito. Ver `CUSTOMIZATION_MAP.md` (KEEP OURS). |
| `packages/api/src/app/resolve.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/app/service.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/code/lifecycle.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/images/authorization.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/images/session.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/mcp/MCPConnectionFactory.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/middleware/management.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/middleware/preAuthTenant.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/middleware/remoteAgentAuth.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/schedules/engine.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/schedules/erasure.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/schedules/service.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/shared-links/access.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/shared-links/config.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/api/src/skills/sync/github.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/data-schemas/src/config/tenantContext.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/data-schemas/src/methods/accessRole.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/data-schemas/src/methods/import.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/data-schemas/src/methods/mcpAuthorizationFenceRetry.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/data-schemas/src/methods/systemGrant.ts` | UPSTREAM IDÊNTICO; fora do escopo |
| `packages/data-schemas/src/tenant/conformance.ts` | UPSTREAM IDÊNTICO; fora do escopo |

## Integração e limites conhecidos

As PRs de CLI são independentes contra a base, mas várias acrescentam entradas próximas em `fork-audit/contracts.json`: por exemplo, as árvores das PRs #188 e #208 entram em conflito nesse arquivo. A integração sequencial exige preservar todas as entradas de contrato e validar novamente a árvore combinada; não houve merge neste trabalho.

As PRs #223 e #224 interrompem a migração quando projetos legados com referências não têm tenant; a atribuição deve ser revisada antes de migrar.

A PR #218 desabilita a administração global e por IP e deixa bans de IP intactos ao limpar um usuário; esses fluxos precisam de isolamento próprio para serem restaurados.

As PRs #216 e #217 devem ser integradas em conjunto: ambas passam a utilizar o mesmo formato de histórico por tenant, e o formato legado exige atribuição manual ou reenvio explicitamente autorizado. Em árvore simulada, 10 testes individuais passaram em modo estrito e um ensaio executou os dois scripts sequencialmente em ambos os modos: o segundo respeitou o histórico do primeiro; envios e histórico foram simulados. O ensaio está em `docs/tenant-audit-probes/welcome-combined.probe.cjs`; para repeti-lo após combinar os códigos, copie-o para `config/__tests__/welcome-combined.probe.spec.js` e execute-o com Jest no workspace `config`. A combinação tem conflito textual em `fork-audit/contracts.json`.

As PRs que introduzem seleção explícita de tenant mudam a interface dos scripts e as automações precisam ser atualizadas antes do uso. As PRs #212 e #213 recusam `--delete-physical`, e a #215 bloqueia a limpeza de blobs, enquanto a propriedade de caminhos e as referências concorrentes em armazenamento compartilhado não estiverem protegidas. A sobreposição dos três conjuntos de código, com o auxiliar compartilhado idêntico e contratos omitidos, passou em 16 testes focados em modo estrito; não foi feita integração real nem merge.

A PR #229 introduz `node config/ensure-tenant-roles.js <tenant-id>` como inicialização idempotente dos papéis de cada tenant. O provisionamento deve invocá-lo para cada tenant; o boot mantém apenas papéis globais/legados e não executa esse comando. A integração externa pertence ao clone Ansible reservado a outro worker e será tratada em PR separada; ela ainda não foi implementada ou validada aqui.

## Sequência proposta para integração

A decisão de integrar é do dono e depende dos checks verdes nos heads correspondentes. Uma sequência que reduz dependências é:

1. #188, que introduz o auxiliar de CLI por tenant compartilhado pelas demais correções de scripts.
2. #190–#211, exceto #192; depois #218–#224 e #227, preservando todas as entradas de contrato ao atualizar cada árvore.
3. #189, #192 e #228 como bloco de retenção; executar novamente os testes combinados após resolver o conflito de contratos.
4. #212, #213 e #215 como bloco de limpeza, preservando os bloqueios de exclusão física; #216 e #217 em conjunto pelo histórico compartilhado.
5. #225, #226 e #229–#231, independentes do auxiliar de CLI; a integração externa de #229 no provisionamento é pré-requisito separado do golden #359.
6. #214 por último, quando a cobertura pendente e os checks estiverem concluídos.

Não foi feito merge nem deploy. As PRs foram abertas contra a mesma base e, ao integrá-las sequencialmente, os contratos e testes precisam ser novamente reconciliados e executados na árvore resultante.
