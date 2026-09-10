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
#         pricing/provider-costs.yaml de FORA de api/.
# client  a árvore de client/ e os packages contra os quais ele builda.
#
# O arquivo do workflow, ESTE arquivo e o local-ci entram nos dois filtros:
# mexer no que decide o que rodar força run cheia, em qualquer direção.
CI_API_RE='^(api|packages|pricing)/|^package(-lock)?\.json$|^\.github/workflows/labschat-ci\.yml$|^scripts/(lib/ci-paths\.sh|local-ci\.sh)$'
CI_CLIENT_RE='^(client|packages)/|^package(-lock)?\.json$|^\.github/workflows/labschat-ci\.yml$|^scripts/(lib/ci-paths\.sh|local-ci\.sh)$'

# Imprime true/false: a lista de arquivos ($1, um por linha) casa o filtro ($2)?
ci_paths_match() {
  if [ -n "$1" ] && printf '%s\n' "$1" | grep -Eq "$2"; then echo true; else echo false; fi
}
