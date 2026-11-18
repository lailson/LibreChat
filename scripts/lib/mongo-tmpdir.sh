# Os dbPaths do mongodb-memory-server em disco, para os runners locais
# (local-ci.sh, precheck.sh) — o que a action labschat-ci-setup faz na CI.
#
# Com /tmp em tmpfs, cada mongod de teste cobrava RAM pelos journals, e um spec
# morto (--forceExit, SIGKILL) deixava o dbPath para trás: em 09-10/11 o /tmp
# chegou a 95% e o mongod caiu em fassert (task #397). Aqui cada run ganha um
# diretório em disco que o trap apaga. Só os mongods das suítes do jest mudam
# de lugar: quem lê MONGOMS_TMPDIR é config/jest.setup.mongo.cjs.
#
# Um MONGOMS_TMPDIR que já venha exportado é do dev (outro disco, um dbPath
# guardado para investigar): fica como está, e nada aqui o apaga.
#
# Uso: `. scripts/lib/mongo-tmpdir.sh; mongo_tmpdir <rótulo>` no shell do
# script (não num subshell), antes das suítes; o trap de EXIT é dele.
mongo_tmpdir() {
  local rotulo=${1:-runner} cache_home base
  if [ -n "${MONGOMS_TMPDIR:-}" ]; then
    export MONGOMS_TMPDIR
    return 0
  fi
  # XDG: um XDG_CACHE_HOME relativo é inválido e se ignora — e o setup recusa
  # MONGOMS_TMPDIR relativo.
  cache_home=${XDG_CACHE_HOME:-}
  [ "${cache_home#/}" = "$cache_home" ] && cache_home=$HOME/.cache
  base=$cache_home/labschat-local-ci
  mkdir -p "$base" || return 1
  # O que uma run morta sem trap (SIGKILL, OOM, terminal fechado) deixou para
  # trás. Um dia, e não horas: outra run (local-ci ou pre-push) pode estar
  # rodando agora com o diretório dela aqui.
  find "$base" -mindepth 1 -maxdepth 1 -name 'mongo.*' -mmin +1440 -exec rm -rf {} +
  MONGOMS_TMPDIR=$(mktemp -d "$base/mongo.XXXXXX") || {
    echo "$rotulo: não criei o diretório dos mongods em $base" >&2
    return 1
  }
  export MONGOMS_TMPDIR
  # Soma ao trap de EXIT que o script já tenha (o precheck apaga o `regra` das
  # tags num), em vez de trocá-lo. `trap -p` cita o comando entre aspas simples
  # e escreve cada aspa simples interna como '\''.
  local anterior
  anterior=$(trap -p EXIT)
  anterior=${anterior#"trap -- '"}
  anterior=${anterior%"' EXIT"}
  anterior=${anterior//"'\\''"/"'"}
  trap "rm -rf \"\$MONGOMS_TMPDIR\"${anterior:+; $anterior}" EXIT
}
