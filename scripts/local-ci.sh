#!/usr/bin/env bash
# O labschat-ci inteiro, job por job, nesta máquina — para gastar minuto de
# runner só no que passar aqui primeiro.
#
# Onde o precheck.sh (hook de pre-push) é rápido e por-diff, este é o espelho
# FIEL do workflow: mesmos filtros (scripts/lib/ci-paths.sh, a mesma fonte que
# o job `changes` lê), mesmos comandos, mesma ordem, mesma preparação de
# ambiente. O que aqui passa, lá passa; o que aqui pula, lá pula — e o resumo
# final diz qual das duas runs a CI faria.
#
#   ./scripts/local-ci.sh                 diff contra origin/main (o padrão)
#   ./scripts/local-ci.sh --all           tudo, ignorando filtros (pré-release)
#   BASE=origin/dev ./scripts/local-ci.sh
#
# Diferenças declaradas do CI, nenhuma delas muda veredito:
#   - `setup` reconstrói os packages só quando o dist está mais velho que o
#     src; o CI parte sempre de zero e builda sempre;
#   - suites rodam com o workers padrão do jest local, não com os
#     shards que o workflow não usa mais.
set -uo pipefail
cd "$(dirname "$0")/.."

BASE=${BASE:-origin/main}
TUDO=0
[ "${1:-}" = "--all" ] && { TUDO=1; shift; }
[ -n "${1:-}" ] && BASE=$1

# scripts/lib/ci-paths.sh: a mesma fonte que o job `changes` do workflow lê.
. scripts/lib/ci-paths.sh

verde=$'\033[0;32m'; vermelho=$'\033[0;31m'; amarelo=$'\033[0;33m'
negrito=$'\033[1m'; zero=$'\033[0m'
falhas=0
declare -a linhas_resumo=()

agora_segs() { date +%s.%N; }
ini_total=$(agora_segs)
ini_passo=''

titulo() {
  ini_passo=$(agora_segs)
  printf '\n%s==> %s%s\n' "$negrito" "$1" "$zero"
}
fecha() { # $1 ok|fail|skip  $2 rótulo
  local dur
  dur=$(awk -v a="$ini_passo" -v b="$(agora_segs)" 'BEGIN{printf "%.0fs", b-a}')
  if [ "$1" = ok ]; then
    printf '  %sok%s   %s (%s)\n' "$verde" "$zero" "$2" "$dur"
    linhas_resumo+=("ok   $2 ($dur)")
  elif [ "$1" = skip ]; then
    printf '  %spula%s %s — o diff não alcança\n' "$amarelo" "$zero" "$2"
    linhas_resumo+=("pula $2")
  else
    printf '  %sFAIL%s %s (%s)\n' "$vermelho" "$zero" "$2" "$dur"
    linhas_resumo+=("FAIL $2 ($dur)")
    falhas=$((falhas + 1))
  fi
}

# --- changes: os mesmos filtros que a CI aplicará ---------------------------
if [ "$TUDO" = 1 ]; then
  API=true; CLIENT=true
else
  git rev-parse --verify --quiet "$BASE" >/dev/null || {
    printf '%s não existe; rode `git fetch origin` primeiro\n' "$BASE" >&2
    exit 2
  }
  arquivo=$( { git diff --name-only "$BASE"...HEAD 2>/dev/null; git diff --name-only; git diff --name-only --cached; } | sort -u)
  if [ -z "$arquivo" ]; then
    printf 'nada mudou contra %s (use --all para rodar tudo)\n' "$BASE"
    exit 0
  fi
  API=$(ci_paths_match "$arquivo" "$CI_API_RE")
  CLIENT=$(ci_paths_match "$arquivo" "$CI_CLIENT_RE")
fi

printf 'diff contra %s (ou --all): api=%s client=%s\n' \
  "$([ "$TUDO" = 1 ] && echo '--all' || echo "$BASE")" "$API" "$CLIENT"
if [ "$API" != true ] && [ "$CLIENT" != true ]; then
  printf '  %srun leve: a CI rodaria só changes (com guard e fork-audit) e lint (~3 min de runner)%s\n' "$amarelo" "$zero"
fi

# --- workflow-guard (bloco do job changes no CI): sempre ----------------------
titulo 'Neutered-workflow guard'
if node scripts/check-neutered-workflows.js; then fecha ok 'guard'; else fecha fail 'guard'; fi

# --- config/ smoke: sempre, espelhando o job changes do CI --------------------
titulo 'config/ require smoke'
if node scripts/smoke-config-requires.cjs; then
  fecha ok 'config smoke'
else
  fecha fail 'config smoke (requires mortos em config/)'
fi

# --- versões das ferramentas: sempre, espelhando o job changes do CI -----------
titulo 'Versões de oxlint/oxfmt coerentes'
if node scripts/check-tool-versions.cjs; then
  fecha ok 'tool-versions'
else
  fecha fail 'tool-versions (hook e gate em versões diferentes)'
fi

# --- base upstream (Chart x travessia.json): sempre, espelhando o job changes
titulo 'Leitor da base upstream (prova; a leitura só avisa)'
# Como no CI: só a prova do leitor falha; a leitura só avisa (DECISIONS #15).
if node scripts/upstream-version.selftest.cjs >/dev/null; then
  fecha ok 'upstream-version (prova)'
else
  fecha fail 'upstream-version (prova do leitor vermelha)'
fi
# A leitura só avisa (os avisos vão para o terminal), com a mesma linha de
# resumo do job changes do CI; código fora de 0/3/4/5 é defeito e é dito.
rc_upstream=0
base_upstream=$(node scripts/upstream-version.cjs) || rc_upstream=$?
case "$rc_upstream" in
  0) printf '  base upstream: %s\n' "$base_upstream" ;;
  3|4|5) printf '  %saviso%s  sem base upstream utilizável; ver os avisos acima\n' "$amarelo" "$zero" ;;
  *) printf '  %saviso%s  scripts/upstream-version.cjs saiu %s: defeito do leitor (a prova acima devia pegar)\n' "$amarelo" "$zero" "$rc_upstream" ;;
esac

# --- vigia da fila: sempre, espelhando o job changes do CI ------------------
titulo 'Prova do vigia da fila'
if node scripts/queue-watch.selftest.cjs >/dev/null; then
  fecha ok 'queue-watch (prova)'
else
  fecha fail 'queue-watch (prova do vigia vermelha)'
fi

# --- sentinelas (labschat-sentinelas.yml): sempre, espelhando o job changes do CI
titulo 'Prova dos sentinelas'
if node scripts/sentinelas.selftest.cjs >/dev/null; then
  fecha ok 'sentinelas (prova)'
else
  fecha fail 'sentinelas (prova da provisão/manifesto vermelha)'
fi

# --- gate do labschat-image x jobs do labschat-ci: sempre, espelhando o job lint
titulo 'Gate do labschat-image lista os jobs Tests/Build (prova + checagem)'
if node scripts/check-image-gate-jobs.selftest.cjs; then
  if node scripts/check-image-gate-jobs.cjs; then
    fecha ok 'image-gate-jobs'
  else
    fecha fail 'image-gate-jobs (REQUIRED_JOBS e labschat-ci.yml divergem)'
  fi
else
  fecha fail 'image-gate-jobs (prova do checker vermelha)'
fi

# --- lint & format: repositório inteiro, versões pinadas como no CI ----------
titulo 'Lint & format (oxlint/oxfmt, repo inteiro)'
if npx --yes oxlint@1.67.0; then
  if npx --yes oxfmt@0.52.0 --check "**/*.{js,jsx,ts,tsx,cjs}"; then
    fecha ok 'oxlint + oxfmt'
  else
    fecha fail 'oxfmt (rode: npx oxfmt@0.52.0 --write "**/*.{js,jsx,ts,tsx,cjs}")'
  fi
else
  fecha fail 'oxlint'
fi

# --- setup: packages só se o dist estiver velho -----------------------------
if [ "$API" = true ] || [ "$CLIENT" = true ]; then
  titulo 'Install & build packages (setup)'
  precisa=0
  for pkg in data-provider data-schemas api client; do
    dist="packages/$pkg/dist"
    if [ ! -e "$dist" ]; then precisa=1; break; fi
    if find "packages/$pkg/src" -newer "$dist" -print -quit 2>/dev/null | grep -q .; then
      precisa=1; break
    fi
  done
  if [ "$precisa" = 0 ]; then
    fecha ok 'setup (dists em dia, build pulado)'
  elif npm run build:packages; then
    fecha ok 'setup (build:packages)'
  else
    fecha fail 'setup (build:packages)'
  fi
else
  titulo 'Install & build packages (setup)'
  fecha skip 'setup'
fi

# dbPaths do mongodb-memory-server em disco, num diretório desta run que o
# trap apaga, como o `_temp` do runner na CI: com /tmp em tmpfs, os journals
# cobram RAM e um spec morto deixa o dbPath para trás (task #397). Só os
# mongods mudam de lugar — ver config/jest.setup.mongo.cjs. Um MONGOMS_TMPDIR
# que já venha exportado é do dev (outro disco, um dbPath guardado para
# investigar): fica como está, e nada aqui o apaga.
if [ -z "${MONGOMS_TMPDIR:-}" ]; then
  # XDG: um XDG_CACHE_HOME relativo é inválido e se ignora — e o setup recusa
  # MONGOMS_TMPDIR relativo.
  cache_home=${XDG_CACHE_HOME:-}
  [ "${cache_home#/}" = "$cache_home" ] && cache_home=$HOME/.cache
  mongo_tmp_base=$cache_home/labschat-local-ci
  mkdir -p "$mongo_tmp_base"
  # O que uma run morta sem trap (SIGKILL, OOM, terminal fechado) deixou para
  # trás. Um dia, e não horas: outra local-ci (ou o pre-push) pode estar
  # rodando agora com o diretório dela aqui.
  find "$mongo_tmp_base" -mindepth 1 -maxdepth 1 -name 'mongo.*' -mmin +1440 -exec rm -rf {} +
  MONGOMS_TMPDIR=$(mktemp -d "$mongo_tmp_base/mongo.XXXXXX") || {
    echo "local-ci: não criei o diretório dos mongods em $mongo_tmp_base" >&2
    exit 1
  }
  trap 'rm -rf "$MONGOMS_TMPDIR"' EXIT
fi
export MONGOMS_TMPDIR

# --- tests (api) -------------------------------------------------------------
if [ "$API" = true ]; then
  titulo 'Tests (api)'
  mkdir -p api/data
  echo '{}' > api/data/auth.json
  cp api/test/.env.test.example api/test/.env.test
  if (cd api && npm run test:ci -- --forceExit); then fecha ok 'Tests (api)'; else fecha fail 'Tests (api)'; fi
  titulo 'Tests (config, ops scripts)'
  if npx --no-install jest --config config/jest.config.js --ci --forceExit; then
    fecha ok 'Tests (config)'
  else
    fecha fail 'Tests (config)'
  fi
else
  titulo 'Tests (api)'
  fecha skip 'Tests (api)'
  titulo 'Tests (config, ops scripts)'
  fecha skip 'Tests (config)'
fi

# --- tests (packages) --------------------------------------------------------
if [ "$API" = true ]; then
  for pkg in api data-provider data-schemas; do
    titulo "Tests (pkg: $pkg)"
    if (cd "packages/$pkg" && npm run test:ci -- --forceExit); then
      fecha ok "Tests (pkg: $pkg)"
    else
      fecha fail "Tests (pkg: $pkg)"
    fi
  done
else
  for pkg in api data-provider data-schemas; do
    titulo "Tests (pkg: $pkg)"
    fecha skip "Tests (pkg: $pkg)"
  done
fi

# --- tests (client) ----------------------------------------------------------
if [ "$CLIENT" = true ]; then
  titulo 'Tests (client)'
  if (cd client && npm run test:ci -- --forceExit); then fecha ok 'Tests (client)'; else fecha fail 'Tests (client)'; fi
  # mesmo passo que a CI: assinaturas novas de tsc fecham (classe do crash de 12/09)
  titulo 'tsc ratchet (client)'
  if node scripts/tsc-ratchet.cjs; then fecha ok 'tsc ratchet'; else fecha fail 'tsc ratchet (erro de tipo NOVO — conserte ou justifique com --update)'; fi
  titulo 'i18n watch (client)'
  if node scripts/i18n-watch.cjs; then fecha ok 'i18n watch'; else fecha fail 'i18n watch (chave usada e SEM tradução)'; fi
else
  titulo 'Tests (client)'
  fecha skip 'Tests (client)'
fi

# --- build (client) ----------------------------------------------------------
if [ "$CLIENT" = true ]; then
  titulo 'Build (client)'
  if (cd client && npm run build:ci); then
    fecha ok 'Build (client)'
    titulo 'Service worker invariants (artefato)'
    if node config/check-sw-invariants.js client/dist; then
      fecha ok 'sw-invariants'
    else
      fecha fail 'sw-invariants (NavigationRoute órfã: o SW não instala)'
    fi
  else
    fecha fail 'Build (client)'
    # `fecha fail`, não `fecha skip`: o skip crava o sufixo "o diff não alcança",
    # e aqui o sensor não ficou fora de escopo — ficou sem artefato porque o
    # build quebrou. Dizer "fora de escopo" manda o operador procurar no lugar
    # errado.
    titulo 'Service worker invariants (artefato)'
    fecha fail 'sw-invariants (nao rodou: o build do client falhou acima)'
  fi
else
  titulo 'Build (client)'
  fecha skip 'Build (client)'
  titulo 'Service worker invariants (artefato)'
  fecha skip 'sw-invariants'
fi

# --- resumo ------------------------------------------------------------------
dur_total=$(awk -v a="$ini_total" -v b="$(agora_segs)" 'BEGIN{printf "%.0fs", b-a}')
printf '\n%s%s local-ci em %s%s\n' "$negrito" "Resumo" "$dur_total" "$zero"
for l in "${linhas_resumo[@]}"; do printf '  %s\n' "$l"; done
if [ "$falhas" -gt 0 ]; then
  printf '\n%s%d passo(s) falharam — a CI falharia igual.%s\n' "$vermelho" "$falhas" "$zero"
  exit 1
fi
printf '\n%studo que a CI rodaria passou localmente%s\n' "$verde" "$zero"
