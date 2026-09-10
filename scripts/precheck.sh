#!/usr/bin/env bash
# What labschat-ci would run, on the paths this branch actually touched.
#
# It exists because CI minutes are the scarce resource here: this is a private
# repo on the free plan, and running out of them is what produced the
# hand-built v0.2.6 image. A run costs ~20 minutes of runner; the same suites
# cost seconds locally, where node_modules and the package dists already exist.
#
# It is NOT the gate — labschat-ci is, and it runs the whole thing on a clean
# checkout. This only catches, before the push, what would have failed after.
#
#   ./scripts/precheck.sh          against origin/main
#   BASE=origin/dev ./scripts/precheck.sh
#   SKIP_TESTS=1 ./scripts/precheck.sh    lint and format only
#
# The pre-push hook that calls it only fires where husky is wired: this repo
# ships `.husky/` but no `prepare` script, so `core.hooksPath` is unset on a
# fresh clone and NEITHER hook runs — pre-commit included. One command, once:
#
#   git config core.hooksPath .husky

set -uo pipefail
cd "$(dirname "$0")/.."

BASE=${BASE:-origin/main}
verde=$'\033[0;32m'; vermelho=$'\033[0;31m'; negrito=$'\033[1m'; zero=$'\033[0m'
falhas=0

titulo() { printf '%s==> %s%s\n' "$negrito" "$1" "$zero"; }
ok() { printf '  %sok%s  %s\n' "$verde" "$zero" "$1"; }
falhou() { printf '  %sFAIL%s  %s\n' "$vermelho" "$zero" "$1"; falhas=$((falhas + 1)); }

git rev-parse --verify --quiet "$BASE" >/dev/null || {
	printf '%s não existe; rode `git fetch origin` primeiro\n' "$BASE" >&2
	exit 2
}

mapfile -t alterados < <(git diff --name-only "$BASE"...HEAD)
if [[ ${#alterados[@]} -eq 0 ]]; then
	printf 'nada mudou contra %s\n' "$BASE"
	exit 0
fi

printf '%s arquivo(s) alterado(s) contra %s\n\n' "${#alterados[@]}" "$BASE"

# --- lint e formato, só nos arquivos tocados -------------------------------
mapfile -t fontes < <(printf '%s\n' "${alterados[@]}" | grep -E '\.(js|jsx|ts|tsx)$' | grep -v '^packages/[^/]*/dist/' || true)

if [[ ${#fontes[@]} -gt 0 ]]; then
	titulo "oxlint (${#fontes[@]} arquivo(s))"
	if npx --yes oxlint@1.67.0 "${fontes[@]}"; then ok "oxlint"; else falhou "oxlint"; fi

	titulo "oxfmt --check"
	if npx --yes oxfmt@0.52.0 --check "${fontes[@]}"; then ok "oxfmt"; else falhou "oxfmt (rode: npx oxfmt@0.52.0 <arquivos>)"; fi
else
	titulo "oxlint / oxfmt"
	ok "nenhuma fonte JS/TS alterada"
fi

[[ ${SKIP_TESTS:-0} == 1 ]] && {
	printf '\nSKIP_TESTS=1; suites puladas\n'
	exit $((falhas > 0))
}

# --- suítes, só as que o diff alcança --------------------------------------
# Os mesmos filtros do job `changes` do labschat-ci, da mesma fonte que ele
# lê (scripts/lib/ci-paths.sh). Divergir aqui era o risco clássico: a versão
# antiga selecionava por gatilhos próprios e um diff só em pricing/ passava
# local enquanto a CI rodava — e possivelmente furava — a suíte api.
# Um workspace roda inteiro quando o filtro acende: descobrir o teste afetado
# por arquivo é o trabalho do `--onlyChanged` do jest, e ele erra em mudança
# de util compartilhado — que é justamente onde se quer o sinal.
. scripts/lib/ci-paths.sh
lista=$(printf '%s\n' "${alterados[@]}")
TOCA_API=$(ci_paths_match "$lista" "$CI_API_RE")
TOCA_CLIENT=$(ci_paths_match "$lista" "$CI_CLIENT_RE")

if [ "$TOCA_API" = true ]; then
  titulo 'Tests (api)'
  if (cd api && npm run test:ci -- --forceExit --silent); then ok "api"; else falhou "api"; fi
  for pkg in api data-provider data-schemas; do
    titulo "Tests (pkg: $pkg)"
    if (cd "packages/$pkg" && npm run test:ci -- --forceExit --silent); then ok "pkg: $pkg"; else falhou "pkg: $pkg"; fi
  done
fi

if [ "$TOCA_CLIENT" = true ]; then
  titulo 'Tests (client)'
  if (cd client && npm run test:ci -- --forceExit --silent); then ok "client"; else falhou "client"; fi
fi

printf '\n'
if [[ $falhas -gt 0 ]]; then
	printf '%s%d verificação(ões) falharam — a CI falharia igual%s\n' "$vermelho" "$falhas" "$zero"
	exit 1
fi
printf '%studo verde no que este branch toca%s\n' "$verde" "$zero"
