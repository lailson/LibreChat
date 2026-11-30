# Suíte de invasão entre tenants (card #362, F1–F3)

Teste defensivo do isolamento entre clientes: dois tenants (`invasion-a` e
`invasion-b`) no mesmo Mongo, com usuários de mesmo e-mail, e as rotas reais
montadas sobre supertest com `TENANT_ISOLATION_STRICT=true`. O tenant A ataca o
B; nenhum caso pode passar "no vazio".

## O que cada requisição prova

`api/test/tenant-invasion/harness.js` julga toda chamada (`call` para HTTP,
`judge` para caminhos internos, como o carregamento do file_search no chat):

- **probe do driver** (`attachTenantProbe`, em `packages/data-schemas`): todo
  comando Mongo fica preso ao tenant do ator, ou cai numa exceção revisada e
  documentada em `allowed()` — leitura do JWT, catálogo de papéis de acesso,
  joins `$lookup` por `_id` (`REVIEWED_JOINS`) e o acesso a link público
  (`sharedLinkAccess`);
- **snapshot de B**: as coleções de `protectedModels` do tenant B ficam
  idênticas byte a byte depois de qualquer pedido de A;
- **`touches`**: quando o pedido precisa chegar a uma coleção (a recusa tem de
  vir da busca do alvo dentro de A, não de uma guarda que respondeu antes), a
  chamada exige um comando nela; onde a recusa é por capacidade, há um controle
  positivo do mesmo pedido no tenant de A;
- **controles positivos**: B lê o próprio recurso pela mesma URL; o upload, a
  consulta ao rag e o PATCH de MCP legítimos de A chegam ao destino (gravador do
  rag_api e um servidor MCP real em loopback, do SDK oficial).

## Suítes

| arquivo | cobre |
| --- | --- |
| `http.spec.js` | leitura, edição e deleção por id adivinhado; joins revisados alimentados com documento de B; admin de saldo, papéis e usuários |
| `surface.spec.js` | listagens (agentes, prompts, skills, MCP, memórias, agendamentos, papéis, usuários, busca), link público de B, admin de grants e de grupos |
| `vectors.spec.js` | fronteira com o rag_api: upload, deleção, arquivo de B citado por agente de A, consulta file_search |
| `search.spec.js` | busca em Meili real com índice compartilhado |
| `reporter.spec.js` | o próprio relatório |

## Job de CI e relatório

O job `Tests (tenant invasion)` do `labschat-ci.yml` roda em toda mudança que
acende o filtro `api` (`scripts/lib/ci-paths.sh`, que inclui `packages/`),
drafts inclusive, com um Meili de serviço. O gate de imagem o exige pelo nome.

`reporter.cjs` grava `tenant-invasion-report.json` (artefato de 90 dias) com
`headCommit` (o head empurrado) e `testedCommit` (o merge commit que a run de PR
testou de fato), os casos e `passedCases` por suíte. O resultado só é
`negative` se toda suíte de `REQUIRED_SUITES` rodou e passou ao menos o seu piso
de casos: uma suíte apagada ou esvaziada reprova. Ao acrescentar casos, suba o
piso junto.

Para rodar localmente, com um Meili descartável:

```
docker run -d --rm --name invasion-meili -e MEILI_MASTER_KEY=local-only \
  -p 127.0.0.1::7700 getmeili/meilisearch:v1.35.1
cd api && MEILI_HOST=http://127.0.0.1:<porta> MEILI_MASTER_KEY=local-only \
  npx jest --config test/tenant-invasion/jest.config.cjs --runInBand --forceExit
```
