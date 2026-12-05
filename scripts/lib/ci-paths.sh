# A ÚNICA definição de quais árvores acendem quais jobs do labschat-ci.
#
# Consumida pelo job `changes` do workflow E por todos os runners locais
# (precheck.sh, local-ci.sh). Se um filtro muda aqui, muda em todo lugar ao
# mesmo tempo: uma previsão local que discorda do CI sobre o que rodar é uma
# aprovação vazia com passos extras — o precheck antigo selecionava suítes por
# gatilhos próprios ('^api/', '^packages/X/') e já divergia do workflow
# (pricing/ acende a suíte api no CI e não acendia em lugar nenhum local).
#
# api     tudo o que os testes da app api leem: a árvore de api/, os packages
#         do workspace que eles importam, e pricing/ — o spec de custo carrega
#         pricing/provider-costs.yaml de FORA de api/. config/ entra pelo mesmo
#         motivo: os scripts de billing de lá cobram com o MESMO tx que a api
#         testa, e um diff só-config já conseguiu passar uma versão inteira
#         sem acender nada (cinco requires mortos do merge 0.8.5).
# client  a árvore de client/ e os packages contra os quais ele builda.
#
# O arquivo do workflow, ESTE arquivo e o local-ci entram nos dois filtros:
# mexer no que decide o que rodar força run cheia, em qualquer direção.
CI_API_RE='^(api|packages|pricing|config)/|^Dockerfile(\.multi)?$|^package(-lock)?\.json$|^\.github/(workflows/(labschat-ci|labschat-image)\.yml|actions/)|^scripts/(lib/ci-paths\.sh|local-ci\.sh|smoke-config-requires\.cjs|workflow-watch\.cjs|pricing-watch\.cjs|fx-quote-age\.cjs|fx-quote-age\.casos\.cjs|fx-quote-age\.fixture\.yaml|vendor/js-yaml/js-yaml\.js|check-tool-versions\.cjs)$'
# Os Dockerfiles entram SÓ no de api: config/__tests__/entrypoint.spec.js
# confere o ENTRYPOINT do estágio final dos dois, e sem isso um PR que só mexa
# num Dockerfile não rodaria o guarda que existe para ele.
#
# `check-tool-versions.cjs` entra SÓ no de api: o spec dele vive em
# config/__tests__, que o CI_API_RE acende, e sem isso um PR que só alargue o
# regex do vigia não rodaria o próprio spec.
#
# `.husky/lint-staged.config.js` NÃO entra em filtro nenhum, de propósito:
# nenhuma suíte o lê (o spec do vigia testa funções puras), e quem o valida é o
# `check-tool-versions.cjs` no bloco workflow-guard do job `changes`, que roda
# em todo push e PR. Incluí-lo compraria um `test-api` de até 30min por edição
# de hook, sem cobrir uma linha a mais — num repositório cujo gargalo declarado
# são os minutos de CI.
#
# `config/check-sw-invariants.js` entra no filtro de CLIENT, não só no de api:
# ele é cobrado no job `build`, sobre o `client/dist` recém-construído. Sem
# isto, um PR que mexe SÓ nesse arquivo acende api/packages, pula o `build`
# inteiro e o sensor não roda contra a própria mudança — cobertura zero no
# commit que mais precisa dela.
CI_CLIENT_RE='^(client|packages)/|^config/check-sw-invariants\.js$|^package(-lock)?\.json$|^\.github/workflows/(labschat-ci|labschat-image)\.yml$|^scripts/(lib/ci-paths\.sh|local-ci\.sh|tsc-ratchet\.cjs|tsc-baseline-client\.txt|browser-smoke\.cjs|i18n-watch\.cjs)$'

# Imprime true/false: a lista de arquivos ($1, um por linha) casa o filtro ($2)?
# SEM `grep -q`, de propósito: -q sai no primeiro casamento, o printf do outro
# lado da pipe morre de SIGPIPE e, sob `set -o pipefail`, a pipeline vira
# "falha" — a função devolvia false TENDO casado, só quando a lista era grande
# demais para o buffer da pipe. É o bug que fez a run de PR da #58 pular a
# build num diff de mil arquivos e passar nos pequenos. Sem -q (e com o grep
# lendo tudo para o /dev/null) não há saída precoce e não há SIGPIPE.
ci_paths_match() {
  if [ -n "$1" ] && printf '%s\n' "$1" | grep -E "$2" >/dev/null; then
    echo true
  else
    echo false
  fi
}
