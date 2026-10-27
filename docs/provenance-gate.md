# Gate de procedência do branch padrão

Card #322, decisão da #213 (27/10/2026, opção b): a org fica no plano free e o
"merge só com check verde" é cobrado por CI. **No free nada impede o push direto
no ato** — repo privado não tem branch protection nem ruleset. O gate detecta e
corrige depois, com a janela de uma execução.

Mesmo desenho, arquivos byte-idênticos, em `labschat`, `labschat-dashboard`,
`dashboard` e `labschat-ansible`:

| Arquivo | Papel |
|---|---|
| `scripts/provenance-gate.cjs` | gate e vigia (Node puro, só API do GitHub) |
| `scripts/provenance-gate.selftest.cjs` | a prova: GitHub falso em memória |
| `.github/workflows/[labschat-]provenance-gate.yml` | gate, no push do branch padrão, runner self-hosted |
| `.github/workflows/[labschat-]provenance-gate-health.yml` | vigia (cron hosted) e a prova nas PRs |
| `.github/provenance-gate.json` | **o que muda por repo**: donos, checks obrigatórios, caminhos isentos, nome do workflow |
| `.github/CODEOWNERS` | quem revisa |

No fork os workflows levam o prefixo `labschat-`, exigido pelo guard de workflows
neutralizados; nos outros repos, não.

## O processo

1. Toda mudança no branch padrão entra por **PR**.
2. Merge **só com os checks verdes no head da PR**. Esperar o CI terminar antes
   de clicar em merge: check que ainda roda no momento do merge reprova, mesmo
   que fique verde depois.
3. Push direto, merge com check vermelho ou pendente e push forçado são
   **incidente**: o gate reprova, abre a PR de revert e a issue `provenance-gate`.
4. Emergência do dono: bypass registrado (abaixo), nunca silêncio.

## O que o gate exige

Para cada commit da cadeia de primeiros pais do push (`after` até `before`):

- uma PR **mergeada** no branch padrão cujo `merge_commit_sha` está no push
  (merge commit, squash e rebase passam);
- no **head** da PR, por check (nome + app), a última execução **iniciada antes do
  merge** terminou **antes do merge** com `success`, `neutral` ou `skipped`. O mesmo
  para status de commit, por contexto. Execução iniciada depois do merge (re-run,
  o próprio gate) não conta;
- os `requiredChecks` do config estão entre eles: uma PR cujo CI nem disparou não
  passa porque um check trivial ficou verde;
- pelo menos um check verde. Ausência não é verde.

Exceção: se o CI do repo não dispara para certos caminhos (`paths-ignore`), o
config lista os mesmos globs em `exemptPaths`, e uma PR cujos arquivos casam
**todos** com eles (rename conta pelos dois nomes) dispensa os checks. Hoje só o
`dashboard` usa (`**.md`). Repo sem o campo nem consulta os arquivos da PR.

Push forçado, criação do branch e cadeia que não fecha em `before` reprovam direto.
Erro de API ou config ilegível sai 2 — vermelho como a reprovação. **O gate falha
fechado.**

O script e o config rodam a partir de `before` (o estado já julgado), não do
commit sob julgamento: um push direto que reescreve o gate para se aprovar roda o
gate antigo. Por isso uma mudança no gate só vale a partir do push seguinte ao
seu merge. O julgamento por `workflow_dispatch` é a exceção: roda o gate do head
do branch, porque o `before` dele é escolhido à mão.

## Quando reprova

- **Run vermelha** no commit do branch padrão; o GitHub manda o e-mail de falha a
  quem empurrou.
- **PR de revert** `gate/revert-<sha>`, aberta pelo `github-actions[bot]`: restaura
  a árvore de `before` num commit novo sobre `after` (não reescreve história). Só
  quando o branch ainda está em `after`; se andou, o revert vira pedido na issue,
  porque restaurar `before` desfaria trabalho alheio.
- **Issue** `provenance-gate` com os motivos, o autor, a run e o link do revert.

A PR de revert **não tem CI** — PR aberta com o `GITHUB_TOKEN` não dispara
workflow. O gate a aceita pela regra de restauração: autora `github-actions[bot]`,
branch `gate/revert-*`, trailer `Gate-Restores: <sha>` no head, árvore do commit no
branch padrão igual à do `<sha>`, e `<sha>` ancestral dele. Se o branch andou entre
a abertura e o merge do revert, a árvore difere e o merge do revert reprova; aí o
dono mergeia com bypass.

**Sem laço:** um push reprovado que contém commit de revert do gate nunca gera
outro revert — fica vermelho com issue, e o dono decide.

Quando o `GITHUB_TOKEN` não basta, o gate deixa o pedido na issue:

- **o repo não deixa o Actions abrir PR** — o branch do revert fica pronto e a
  issue traz o link para abrir a PR com um clique. Ligar a opção é ato do dono
  (abaixo);
- **o GitHub recusa gravar uma mudança em `.github/workflows/`** sem a permissão
  `workflows`. No ensaio de 27/10 a API de git data **aceitou** o revert de um
  push que mexia em workflow; o ramo fica como defesa, e o pedido é reverter à
  mão.

## Bypass de emergência do dono

O commit do **topo** do push leva o trailer:

```
Gate-Bypass: produção fora do ar, hotfix do login
```

e quem empurra (`GITHUB_ACTOR`) está em `owners` no config. O gate passa verde e
abre a issue `provenance-gate-bypass` com o motivo, o intervalo e **o que o gate
teria dito**. Feche a issue depois de registrar o pós-incidente. Para um merge de
PR com check vermelho, o trailer vai na mensagem do merge (o GitHub deixa editar
ao mergear).

Trailer vindo de quem não está em `owners` é ignorado e anotado na reprovação.

Para desfazer um revert já aberto de um push legítimo: feche a PR de revert e
empurre um commit vazio com o trailer (`git commit --allow-empty`), que deixa o
registro.

## O vigia: "o gate não rodou"

`provenance-gate-health` roda a cada 6 h no `ubuntu-latest` — hosted de propósito,
porque o que morre é o self-hosted. Ele percorre os primeiros pais do branch padrão
desde a criação do workflow do gate (até 7 dias) e alarma quando:

- um commit não tem run do gate nem cai no intervalo `before..after` de uma (o
  run-name do gate é `gate <before>..<after>`), passada a carência de 30 min;
- a run do gate está na fila há mais de 180 min (runner morto);
- a run terminou sem veredito (cancelada, pulada);
- o head do branch está reprovado no gate;
- o workflow do gate está desativado.

Commit sem run (o GitHub às vezes não cria a run de push): dispare o gate por
`workflow_dispatch` no branch padrão, com `before` = o commit anterior ao push.
Ele julga `before..head` do branch e abre a issue como no push, mas **não reverte
sozinho**: o intervalo pode trazer merges legítimos posteriores, e restaurar
`before` os desfaria. A run cobre o intervalo para o vigia.

O alarme é a run vermelha (e-mail do GitHub) e a issue `provenance-gate-health`,
que o próprio vigia comenta enquanto dura e fecha quando a saúde volta. Limites por
env: `HEALTH_LOOKBACK_DAYS`, `HEALTH_GRACE_MIN`, `HEALTH_QUEUED_MAX_MIN`.

## Limites honestos

- **Não impede**: entre o push ruim e o merge do revert, o branch está quebrado, e
  build ou deploy disparados nessa janela herdam o estado. O release gate de cada
  repo (tag só com CI verde no commit) segue sendo a barreira do que vai a cliente.
- **Um push que apaga os dois workflows cala o gate e o vigia juntos.** Fica no log
  de auditoria e no diff, mas nada acende. Um vigia em outro repo exigiria PAT.
- O GitHub desativa cron de repo sem commit há 60 dias; repo parado também deixa
  de ter push a julgar.
- Commit empurrado com data de commit anterior à janela do vigia e que não é o
  topo pode escapar ao vigia (o gate o julga do mesmo jeito, se rodar).
- Um membro com write pode escrever um workflow que abre PR como
  `github-actions[bot]` num branch `gate/revert-*`; a regra de restauração ainda
  exige que a árvore seja a de um ancestral do branch padrão.
- CODEOWNERS no free só **pede** a review; não a exige.

## Atos do dono

- Ligar, em cada repo, **Settings → Actions → General → Workflow permissions →
  "Allow GitHub Actions to create and approve pull requests"**. Sem isso o gate
  ainda reprova e prepara o branch do revert, mas não abre a PR.
- Conferir que o repo está no grupo de runners do `labschat-ci-1`; se não estiver,
  a run fica na fila e o vigia acusa em 3 h.
- Ensaio de aceite (feito em 27/10 no repo pessoal `lailson/provenance-gate-ensaio`,
  com o `runs-on` hosted; ver a PR do card #322): num repo de ensaio com estes arquivos, empurrar direto no
  branch padrão e ver run vermelha, PR de revert e issue; mergear a PR de revert e
  ver o gate verde; mergear uma PR verde e ver o gate verde sem escrita nenhuma;
  desativar o workflow do gate e rodar o vigia por `workflow_dispatch`.

## Mudar o gate

O script é o mesmo nos quatro repos: mude num, prove
(`node --test scripts/provenance-gate.selftest.cjs`), copie byte a byte para os
outros. Cada repo só difere no `.github/provenance-gate.json` e, no fork, no
prefixo dos workflows. Nos repos com Prettier, os arquivos do gate estão no
`.prettierignore` para continuarem idênticos.
