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
| `.github/workflows/[labschat-]provenance-gate.yml` | gate, no push do branch padrão, runner hosted (`ubuntu-latest`) |
| `.github/workflows/[labschat-]provenance-gate-health.yml` | vigia (cron hosted) e a prova nas PRs |
| `.github/provenance-gate.json` | **o que muda por repo**: donos, checks obrigatórios, caminhos isentos, nome do workflow |
| `.github/CODEOWNERS` | quem responde (declaração; no Free sem efeito em repo privado) |

No fork os workflows levam o prefixo `labschat-`, exigido pelo guard de workflows
neutralizados; nos outros repos, não.

## O processo

1. Toda mudança no branch padrão entra por **PR**.
2. Merge **só com os checks verdes no head da PR**. Esperar o CI terminar antes
   de clicar em merge: check que ainda roda ou está na fila no momento do merge
   reprova, mesmo que fique verde depois — inclusive o de uma run que não está em
   `requiredChecks`.
3. Push direto, merge com check vermelho ou pendente e push forçado são
   **incidente**: o gate reprova, abre a PR de revert e a issue `provenance-gate`.
4. Emergência do dono: bypass registrado (abaixo), nunca silêncio.

## O que o gate exige

Para cada commit da cadeia de primeiros pais do push (`after` até `before`):

- uma PR **mergeada** no branch padrão cujo `merge_commit_sha` está no push
  (merge commit, squash e rebase passam);
- o commit **gravado pelo GitHub** (committer `noreply@github.com`, assinatura
  válida). Um merge feito localmente e empurrado também marca a PR como mergeada,
  e pode carregar código que nenhum check viu; empurrar o head da PR direto no
  branch, idem;
- no **head** da PR, de cada workflow do Actions (por evento) vale a run mais nova
  **criada** até o merge, na tentativa que era a atual no merge (a última iniciada
  até ele), e **todos os checks dela** terminaram **até o merge** com `success`,
  `neutral` ou `skipped`. Job na fila, rodando, ou que só foi criado depois do
  merge por depender de outro job é **pendente** e reprova. O `started_at` do check
  não serve para isso: o GitHub o reescreve para a hora em que o runner pega o job
  (medido: job criado 13:36:10, `started_at` 13:47:09), e um job na fila no merge
  pareceria "iniciado depois". Dois workflows com um job de mesmo nome são checks
  diferentes; nova run ou re-run do mesmo workflow substitui a anterior. Run
  criada depois do merge (re-run, o próprio gate) não conta, e um re-run depois do
  merge não muda o veredito: nem salva uma run que estava vermelha, nem devolve a
  decisão a uma run mais velha, nem reprova uma que estava verde;
- runs de **`workflow_dispatch` e `schedule` não contam**, para nenhum lado:
  alguém disparar um workflow à mão no branch da PR (ou um cron rodar lá) não
  diz nada da PR. Uma run manual vermelha ou cancelada não veta uma PR cujo CI
  de `pull_request` está verde, e uma verde não faz as vezes de um CI que não
  rodou na PR — os checks dela não satisfazem `requiredChecks`;
- a **própria run** julgada de cada workflow concluiu até o merge (o `updated_at`
  da tentativa, que a API dá no lugar de uma hora de fim) com `success`, `neutral`
  ou `skipped`. Um workflow que falha antes de criar jobs (`startup_failure`, YAML
  inválido) ou está na fila sem jobs não deixa check-run nenhum, e sem esta regra
  passaria calado;
- check de app externo (sem run do Actions), por app e nome: a última execução
  **iniciada até o merge** terminou antes dele, com as mesmas conclusões. Status de
  commit, por contexto, o último criado até o merge;
- os `requiredChecks` do config rodaram com **`success`** — `skipped` não prova
  nada. Uma PR cujo CI nem disparou não passa porque um check trivial ficou verde;
- pelo menos um check com `success`. Ausência não é verde, e tudo pulado também não.

Exceção: se o CI do repo não dispara para certos caminhos (`paths-ignore`), o
config lista os mesmos globs em `exemptPaths`, e uma PR cujos arquivos casam
**todos** com eles (rename conta pelos dois nomes) dispensa os checks. Hoje só o
`dashboard` usa (`**.md`). Repo sem o campo nem consulta os arquivos da PR; com
ele, a leitura para na primeira página com arquivo não isento, e uma PR com mais
de 1.000 arquivos não é isenta — é julgada pelos checks.

Push forçado, criação do branch e cadeia que não fecha em `before` reprovam direto.
Erro de API ou config ilegível sai 2 — vermelho como a reprovação. **O gate falha
fechado.**

No push, o script e o config rodam a partir de `before` (o estado já julgado),
não do commit sob julgamento, então mudar só o script num push direto não o
aprova. Por isso uma mudança no gate só vale a partir do push seguinte ao seu
merge. No `workflow_dispatch` não há push sob julgamento, e rodar o script de um
`before` digitado deixaria quem dispara escolher o script: lá vale o do **head do
branch padrão** no momento do dispatch. O do próprio push só julga
quando `before` é anterior à instalação (nem o workflow do gate existia lá);
workflow presente e script ausente em `before` é gate apagado, e falha fechado.
Nenhum job do gate faz `actions/checkout`: script e config vêm pela API de
conteúdo para o `$RUNNER_TEMP` (ver o incidente abaixo). **O workflow em si não
tem essa proteção** — ver os limites.

## Quando reprova

- **Run vermelha** no commit do branch padrão; o GitHub manda o e-mail de falha a
  quem empurrou.
- **PR de revert** `gate/revert-<sha>`, aberta pelo `github-actions[bot]` (ou só o
  branch, com o link para o dono abrir a PR, se o Actions não pode abrir PR): restaura
  a árvore de `before` num commit novo sobre `after` (não reescreve história). Só
  quando o branch ainda está em `after`; se andou, o revert vira pedido na issue,
  porque restaurar `before` desfaria trabalho alheio. **Push forçado não ganha PR
  de revert**: a história foi reescrita, `before` deixou de ser ancestral, e a
  issue traz o `git push --force-with-lease` que a devolve (ato do dono, com
  bypass).
- **Issue** `provenance-gate` com os motivos, o autor, a run e o link do revert.

Aberta pelo bot, a PR de revert **não tem CI** — PR aberta com o `GITHUB_TOKEN`
não dispara workflow. Com "Allow GitHub Actions to create and approve pull
requests" desligado (o estado dos três repos hoje), o gate só deixa o branch, e o
**dono abre a PR** pelo link da issue: aberta por uma pessoa, ela **tem CI**, e
pode ser mesclada antes de ele terminar. Nos dois casos o gate a aceita pela
regra de restauração, qualquer que seja o autor da PR: PR do branch
`gate/revert-*`; head da PR sendo **o commit que o gate gravou** (autor o bot,
committer e assinatura do GitHub — uma PR cujo head é um commit humano empurrado
no branch é julgada como PR comum, pelos checks); merge, squash ou rebase, que
põem no branch padrão a árvore do head; trailers `Gate-Restores: <before>` e `Gate-Reverts: <before>..<after>` com
`<after>` = o pai do commit; árvore do commit no branch padrão igual à de
`<before>`, e `<before>` ancestral dele. Se o branch andou entre
a abertura e o merge do revert, a árvore difere e o merge do revert reprova; aí o
dono mergeia com bypass.

**Sem laço:** um push reprovado que contém revert do gate (a PR dele, ou o commit
do bot empurrado direto ou trazido por um `git merge` local do branch
`gate/revert-*`, em qualquer pai) nunca gera outro revert — fica vermelho com issue, e o
dono decide. Uma linha `Gate-Restores:` escrita à mão num commit humano não
desliga o revert.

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

no **bloco final** da mensagem (como o git lê trailers); quem empurra
(`GITHUB_ACTOR`) está em `owners` no config, e quem **escreveu a mensagem** também:
o autor do commit, ou, num squash/rebase gravado pelo GitHub (em que o autor é o
da PR), quem mergeou (`merged_by`). Um dispatch do dono sobre um commit alheio com
o trailer não vale. O gate passa verde e
abre a issue `provenance-gate-bypass` com o motivo, o intervalo e **o que o gate
teria dito**. Num push que passaria sem ele (nada a ignorar), o trailer não abre
issue: a run só anota que ele não teve efeito. Feche a issue depois de registrar o pós-incidente. Para um merge de
PR com check vermelho, o trailer vai na mensagem do merge (o GitHub deixa editar
ao mergear).

Trailer vindo de quem não está em `owners` é ignorado, e **não reprova
sozinho**: uma PR verde com o trailer passa como qualquer outra, com um aviso na
saída da run; se o push reprovar por outro motivo, o aviso vai também na issue.
**O bypass não vale em `workflow_dispatch`**: lá o "autor" do commit é só o e-mail
que quem o escreveu declarou, sem verificação. Para um bypass, empurre um commit
com o trailer. O
mesmo vale para o trailer que vem do **conteúdo de uma PR do push** — linha que
começa com `Gate-Bypass:` no título, no corpo ou numa mensagem de commit, que o
merge commit e o squash copiam (citação no meio da frase não conta): quem só abre a
PR não ganha o bypass porque o dono clicou em merge. Escreva o trailer ao editar a
mensagem do merge, não na PR. Quando a PR do commit do topo nem aparece no
julgamento (associação commit→PR vazia, push forçado, criação do branch), não há
conteúdo de PR a conferir, e o bypass só vale num commit que o dono criou e
empurrou: um pai só e committer que não é o GitHub. Merge pela UI com o trailer
no título, nesse caso, não vale.

Para desfazer um revert já aberto de um push legítimo: feche a PR de revert e
empurre um commit vazio com o trailer (`git commit --allow-empty`), que deixa o
registro.

## O vigia: "o gate não rodou"

`provenance-gate-health` roda a cada 6 h no `ubuntu-latest`, como o gate. Ele
existe porque um gate que não roda (`[skip ci]`, run que o GitHub não criou,
workflow desativado, fila presa) não acende nada sozinho. Script e config vêm sempre do head do branch
padrão, mesmo num `workflow_dispatch` disparado em outro branch (que roda o YAML
daquele branch, mas não o script). Ele percorre os primeiros pais do branch padrão
desde a criação do workflow do gate (até 7 dias) e alarma quando:

- um commit não tem run do gate nem cai no intervalo `before..after` de uma (o
  run-name do gate é `gate <before>..<after>`), passada a carência de 30 min;
- a run do gate está na fila há mais de 180 min (fila do hosted presa, cota de
  minutos do Actions esgotada);
- a run terminou sem veredito (cancelada, pulada), ou falhou sem deixar a issue
  `provenance-gate` daquele commit aberta pelo `github-actions[bot]` (issue de mesmo
  título aberta por uma pessoa não conta) (o gate saiu 2: API fora, checkout que falhou —
  vermelho, mas sem julgamento nem revert);
  a exceção é a criação do branch padrão com bypass do dono: o workflow pinta a run
  de vermelho (o script era o do próprio push, que não decide a cor), e a issue
  `provenance-gate-bypass` aberta pelo `github-actions[bot]` vale como veredito;
- o head do branch está reprovado no gate (no mesmo commit, o veredito é o da run
  de **push**: um dispatch verde depois não o apaga);
- o workflow do gate está desativado ou ausente (apagado, ou renomeado sem mudar
  o `gateWorkflow` do config);
- a janela tem mais de 300 commits de primeiros pais (ele para e diz onde).

O dispatch só roda **no branch padrão**: em outro ref sai 2 antes de baixar nada
(o head daquele ref traria o script dele). `before` tem de ser um SHA completo **na
cadeia de primeiros pais** do head do branch padrão (até 300 commits), e `after`,
se informado, entre os dois na mesma cadeia: um ancestral qualquer — o 2º pai de
um merge, o head de uma PR — julgaria commits que não entraram por aquele push.
Intervalo fora disso sai 2, sem issue nem veredito.

Commit sem run (o GitHub às vezes não cria a run de push): dispare o gate por
`workflow_dispatch` no branch padrão, com `before` = o commit anterior ao push e
`after` = o topo do push (vazio = head do branch). Ele julga `before..after` e
abre a issue como no push, mas **não reverte sozinho**: o branch já andou, e
restaurar `before` desfaria o que veio depois. A run cobre o intervalo para o vigia.

Run sem veredito (saiu 2 por erro, cancelada, `startup_failure`, presa na fila):
primeiro **Re-run** dela. Se a re-run repetir o erro (ela usa o YAML daquele
commit), o dispatch com o mesmo `before..after`, se **verde**, dá o commit por
julgado. Dispatch não apaga uma reprovação registrada:
num mesmo commit vale a run de push.

O alarme é a run vermelha (e-mail do GitHub) e a issue `provenance-gate-health`,
que o próprio vigia comenta enquanto dura — só quando a lista de problemas muda
desde o último texto dele — e fecha quando a saúde volta. Limites por
env: `HEALTH_LOOKBACK_DAYS`, `HEALTH_GRACE_MIN`, `HEALTH_QUEUED_MAX_MIN`.

## Limites honestos

- **Contra quem quer burlar, o gate não basta.** Num push, o GitHub roda o YAML
  do workflow **que está no commit empurrado**: quem tem write pode reescrever o
  passo do gate (ou apagá-lo) no mesmo push e a run sai verde. O gate pega o erro
  honesto — push direto por engano, merge com check vermelho ou pendente — e deixa
  a tentativa visível no diff; impedir de fato é o que o plano pago entrega
  (branch protection, decisão da #213).
- **`[skip ci]` cala o gate.** O GitHub não roda workflow de push quando a
  mensagem do commit do topo tem `[skip ci]`, `[ci skip]`, `[no ci]`,
  `[skip actions]` ou `[actions skip]`, e não há como o gate optar por fora. O
  vigia acusa o commit sem run em até ~6,5 h; o remédio é o dispatch. Não use
  essas marcas no branch padrão (nem no título de uma PR mergeada com merge
  commit, que vai para a mensagem).
- **Não impede**: entre o push ruim e o merge do revert, o branch está quebrado, e
  build ou deploy disparados nessa janela herdam o estado. O release gate de cada
  repo (tag só com CI verde no commit) segue sendo a barreira do que vai a cliente.
- **Rebase-merge de PR com mais de 100 commits reprova.** O rebase põe no branch
  um commit por commit da PR, e o gate lê no máximo 100 (`MAX_CHAIN`) antes de
  concluir que a cadeia não fecha em `before`. Ler mais custaria duas chamadas de
  API por commit, contra o teto de 1.000 por hora do `GITHUB_TOKEN`. Recomendação:
  desligar **Settings → General → Pull Requests → "Allow rebase merging"** nos
  repos (hoje ligado nos três) e ficar com squash e merge commit, que põem um
  commit só por PR. Até lá, PR grande vai por squash ou merge commit.
- **Renomear um check obrigatório pede duas PRs** (ou o bypass do dono). O config
  vem de `before`, de propósito — é o que impede um push de reescrever as regras
  que o julgam —, então a PR que renomeia o job no CI é julgada pelo
  `requiredChecks` antigo e reprova com "não rodou". E `requiredChecks` exige
  **todos** os nomes (não há "um ou outro"): pôr o nome novo ao lado do antigo
  faria a PR seguinte, que já não roda o antigo, reprovar. A ordem é: primeiro
  uma PR que **tira** o nome antigo de `requiredChecks` (o job ainda roda com
  ele, e ela passa); depois a que renomeia o job e **põe** o nome novo. Entre as
  duas o check fica fora da lista: vermelho ainda reprova, só deixar de rodar não
  é cobrado. Tirar um check obrigatório do CI segue a mesma ordem: config
  primeiro, workflow depois.
- **Um push direto que adultera o vigia o cala até o revert ser mesclado.** O
  vigia roda o script do head do branch padrão, então um push que mexe em
  `healthProblems` (ou no config) passa a valer para ele na hora. O gate desse
  mesmo push roda o script de `before`, reprova e abre o revert; até o merge do
  revert, quem avisa é a run vermelha e a issue `provenance-gate`, não o vigia.
- **Um push que apaga os dois workflows cala o gate e o vigia juntos.** Fica no log
  de auditoria e no diff, mas nada acende. Um vigia em outro repo exigiria PAT.
- O GitHub desativa cron de repo sem commit há 60 dias; repo parado também deixa
  de ter push a julgar.
- O vigia só encerra a descida numa data gravada pelo GitHub (merge pela UI/API)
  ou anterior à instalação do gate: um commit local com data forjada não esconde
  os de baixo, mas um forjado para antes da instalação ainda encerra a descida.
- Um membro com write pode escrever um workflow que abre PR como
  `github-actions[bot]` num branch `gate/revert-*`; a regra de restauração ainda
  exige que a árvore seja a de um ancestral do branch padrão.
- **CODEOWNERS não faz nada no Free em repo privado**: nem pede a review. É a
  declaração de quem responde, e passa a valer se a org mudar de plano.

## Incidente de 27/10: workspace esparso no runner

A primeira versão desta PR rodava a prova do gate no self-hosted com
`actions/checkout` esparso no workspace **padrão** do repo. O
`core.sparseCheckout` e o `.git/info/sparse-checkout` (só os arquivos do gate)
ficaram no workspace do `labschat-ci-1`, e o checkout seguinte de qualquer
workflow do repo saiu sem arquivos (labschat#164, #166, #167, #169 vermelhos). Os
três workspaces (`labschat`, `labschat-dashboard`, `dashboard`) estavam assim. Um
job temporário desta PR apagou os três workspaces (o runner não tem sudo, e os
arquivos são do usuário `runner`), e o próximo checkout clonou do zero. Desde
então, nenhum job do gate faz checkout no self-hosted, e a prova roda em hosted.

O gate em si também saiu do self-hosted (rodada 2 da revisão da PR do card #322):
ele só chama a API, cerca de 1 min, e no `labschat-ci-1` ficava na fila atrás da
suíte de ~50 min do labschat — tempo em que o branch fica sem veredito. E um job
com token de escrita não deve poder cair numa máquina fora do pool confiável: o
grupo também tinha o `thereza-wsl`, máquina pessoal. No hosted, cada run fresca
custa ~1 min dos minutos do Actions por push no branch padrão.

## Atos do dono

- Desligar, em cada repo, **Settings → General → Pull Requests → "Allow rebase
  merging"** (ver os limites: rebase de PR com mais de 100 commits reprova).
- Ligar, em cada repo, **Settings → Actions → General → Workflow permissions →
  "Allow GitHub Actions to create and approve pull requests"**. Sem isso o gate
  ainda reprova e prepara o branch do revert, mas não abre a PR.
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
