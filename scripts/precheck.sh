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
# The pre-push hook that calls it fires wherever husky is wired. Since the
# `prepare: husky` script landed, any `npm install` on a fresh clone wires
# both hooks; clones older than that may still need, once:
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

# --- tags de release: só sobre labschat-ci VERDE naquele commit -------------
# Espelha a regra do gate de imagem (runs de push, conclusão success, no SHA
# descascado da tag). A v0.4.0 foi empurrada quatro vezes contra CI vermelho
# e o gate recusou todas — o portão segurou, mas cada tentativa queimou run e
# a quinta, às 3h, pode encontrar o dia errado. Só protege quem usa o hook;
# o gate continua sendo a última linha. Sem gh autenticado, falha FECHADO:
# quem empurra tag às 3h sem gh é exatamente o cenário desta guarda.
#
# E pela MESMA regra do gate, do mesmo código: as runs que o gate lê (só
# labschat-ci, push, `main` para release ou, para lab, o único
# `merge/upstream-<x>` de que o commit é head;
# TODAS verdes, nenhuma cancelada ou rodando; página completa) e, em cada uma,
# os jobs da lista presentes, nenhum pulado, todos success. Uma run verde com
# suíte pulada o gate recusa, e aprovar aqui queimaria o número de versão.
# Os scripts (image-gate-verdict.cjs e o leitor da lista) e o
# labschat-image.yml vêm do COMMIT DA TAG — é o que o gate daquela tag vai
# rodar —, não da árvore de trabalho.
#
# Tag num commit anterior a esses scripts é RECUSADA aqui, de propósito (falha
# fechada): não há regra da tag para conferir. O gate daquela tag é o antigo,
# que roda do mesmo jeito. Para passar: corte a tag num commit que já tenha
# scripts/image-gate-verdict.cjs; se for mesmo preciso publicar o commit
# antigo, `git push --no-verify` pula só este hook — o gate continua sendo a
# última linha.
if [[ -n ${PUSHED_TAGS:-} ]]; then
	titulo 'Tags (release e lab) passam na regra do gate de imagem (runs e jobs)'
	regra=$(mktemp -d)
	trap 'rm -rf "$regra"' EXIT
	for tag in ${PUSHED_TAGS}; do
		sha=$(git rev-parse --quiet "$tag^{commit}" 2>/dev/null) || {
			falhou "$tag: não resolve para commit"
			continue
		}
		rm -f "$regra"/*
		if ! git show "$sha:scripts/image-gate-verdict.cjs" >"$regra/image-gate-verdict.cjs" 2>/dev/null \
			|| ! git show "$sha:scripts/check-image-gate-jobs.cjs" >"$regra/check-image-gate-jobs.cjs" 2>/dev/null \
			|| ! git show "$sha:.github/workflows/labschat-image.yml" >"$regra/labschat-image.yml" 2>/dev/null; then
			falhou "$tag: ${sha:0:9} é anterior à regra do gate (sem scripts/image-gate-verdict.cjs) — ver o comentário acima para como passar"
			continue
		fi
		# O leitor da lista usa js-yaml; a cópia mora fora do repo, então o
		# node_modules daqui vai por NODE_PATH.
		if ! env_gate=$(NODE_PATH="$PWD/node_modules" node "$regra/check-image-gate-jobs.cjs" env-of "$regra/labschat-image.yml"); then
			printf '%s\n' "$env_gate"
			falhou "$tag: não deu para ler REQUIRED_JOBS/GATED_PATTERN do labschat-image.yml da tag"
			continue
		fi
		lista=$(jq -r .REQUIRED_JOBS <<<"$env_gate")
		padrao=$(jq -r .GATED_PATTERN <<<"$env_gate")
		nome=${tag#refs/tags/}
		# Tag de lab: o gate exige que o commit seja head de EXATAMENTE um
		# merge/upstream-<x>, e lê as runs só desse branch. Mesma API, mesma regra.
		lab=''
		if [[ $nome == homolog-* ]]; then
			if ! heads=$(gh api --paginate "repos/TheCapybaraLabs/labschat/commits/$sha/branches-where-head" --jq '.[].name'); then
				falhou "$tag: gh não respondeu (branches-where-head) — sem como achar o branch de lab de ${sha:0:9}"
				continue
			fi
			if ! lab=$(printf '%s\n' "$heads" | node "$regra/image-gate-verdict.cjs" lab-branch "$nome"); then
				falhou "$tag: ${sha:0:9} não é head de um único merge/upstream-* (ver acima)"
				continue
			fi
		fi
		# stderr do gh à mostra: sem ele, um 401 ou um rate limit viram só
		# "não respondeu".
		if ! pagina=$(gh api "repos/TheCapybaraLabs/labschat/actions/runs?head_sha=$sha&per_page=100"); then
			falhou "$tag: gh não respondeu — sem como conferir o labschat-ci em ${sha:0:9}"
			continue
		fi
		if ! ids=$(printf '%s' "$pagina" | node "$regra/image-gate-verdict.cjs" runs "$sha" "$nome" ${lab:+"$lab"}); then
			falhou "$tag: as runs de ${sha:0:9} não passam no gate de imagem (ver acima)"
			continue
		fi
		tag_ok=1
		for rid in $ids; do
			if ! jobs=$(gh api "repos/TheCapybaraLabs/labschat/actions/runs/$rid/jobs?per_page=100"); then
				falhou "$tag: não deu para listar os jobs da run $rid"
				tag_ok=0
				continue
			fi
			# Lista e padrão só no ambiente desta chamada, sem export.
			if ! printf '%s' "$jobs" | REQUIRED_JOBS="$lista" GATED_PATTERN="$padrao" node "$regra/image-gate-verdict.cjs" verdict "$rid"; then
				falhou "$tag: a run $rid não passa no gate de imagem (ver acima)"
				tag_ok=0
			fi
		done
		[[ $tag_ok == 1 ]] && ok "$tag: labschat-ci verde e suíte completa em ${sha:0:9}"
	done
fi

mapfile -t alterados < <(git diff --name-only "$BASE"...HEAD)
if [[ ${#alterados[@]} -eq 0 ]]; then
	printf 'nada mudou contra %s\n' "$BASE"
	# Push só de tag chega aqui: a veredito é o das tags, não o do diff
	exit $((falhas > 0))
fi

printf '%s arquivo(s) alterado(s) contra %s\n\n' "${#alterados[@]}" "$BASE"

# --- lint e formato, REPOSITÓRIO INTEIRO — mesmo escopo da CI ---------------
# Era só-diff, e a CI linta tudo: um erro em arquivo fora do diff passava
# aqui e acendia lá — foi assim que o commit da própria guarda de tag entrou
# vermelho (3 erros de no-regex-spaces num .cjs que o filtro local nem
# selecionava). Lint de repo inteiro custa segundos; a divergência custava
# a credibilidade do hook. Os comandos são IDÊNTICOS aos do job de lint da
# CI, incluindo o glob com .cjs (o oxlint bare já cobre .cjs por padrão; o
# glob do oxfmt precisa dele explícito).
# O hook de commit, o local-ci, este arquivo e o workflow fixam oxlint/oxfmt
# cada um por conta própria. Divergirem reabre o laço de 12/09/2026 — o hook
# formata num estilo e o gate cobra outro.
titulo 'Versões de oxlint/oxfmt coerentes'
if node scripts/check-tool-versions.cjs; then ok 'tool-versions'; else falhou 'tool-versions'; fi

# Leitor da base upstream (DECISIONS #15): a label nunca bloqueia, só a prova
# do leitor — e aqui só quando o leitor ou a prova mudaram; o workflow-guard e
# o local-ci a rodam sempre. Sem `grep -q`: sob pipefail, a saída precoce mata
# o printf de SIGPIPE e um casamento vira "não casou" (ver ci-paths.sh).
if printf '%s\n' "${alterados[@]}" | grep '^scripts/upstream-version' >/dev/null; then
	titulo 'Prova do leitor da base upstream'
	if node scripts/upstream-version.selftest.cjs >/dev/null; then ok 'upstream-version (prova)'; else falhou 'upstream-version (prova)'; fi
fi

# Abertura do seletor de anexo do browser-smoke (incidente 2026-10-13): só
# quando o smoke ou o lib dele mudaram. Abre chromium, ~20s; o cache local do
# playwright já o tem. O stdout (um bloco por caso) vai fora; o stderr fica, e
# é nele que a prova lista cada falha com o nome do caso.
if printf '%s\n' "${alterados[@]}" | grep -E '^scripts/(browser-smoke|lib/smoke)' >/dev/null; then
	titulo 'Prova do seletor de anexo do browser-smoke'
	if node scripts/browser-smoke.selftest.cjs >/dev/null; then ok 'browser-smoke (prova)'; else falhou 'browser-smoke (prova)'; fi
fi

titulo 'oxlint (repo inteiro, como a CI)'
if npx --yes oxlint@1.67.0; then ok 'oxlint'; else falhou 'oxlint'; fi

titulo 'oxfmt --check (repo inteiro, como a CI)'
if npx --yes oxfmt@0.52.0 --check '**/*.{js,jsx,ts,tsx,cjs}'; then
	ok 'oxfmt'
else
	falhou 'oxfmt (rode: npx oxfmt@0.52.0 --write "**/*.{js,jsx,ts,tsx,cjs}")'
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
  # Suíte de config/: ficou sem executor nenhum por tempo indeterminado, com um
  # spec quebrado que ninguém via. NÃO inclui o check-sw-invariants — aquele
  # precisa do client/dist construído, e um build de ~2min no pre-push custaria
  # mais do que o hook vale; o gate e o `npm run ci:local` o cobrem.
  titulo 'Tests (config, ops scripts)'
  if npx --no-install jest --config config/jest.config.js --ci --forceExit --silent; then
  	ok "config"
  else
  	falhou "config"
  fi
  for pkg in api data-provider data-schemas; do
    titulo "Tests (pkg: $pkg)"
    if (cd "packages/$pkg" && npm run test:ci -- --forceExit --silent); then ok "pkg: $pkg"; else falhou "pkg: $pkg"; fi
  done
fi

if [ "$TOCA_CLIENT" = true ]; then
  titulo 'Tests (client)'
  # LC_ALL: specs da base 0.8.8 formatam datas/números via Intl com locale do
# processo (upstream assume en-US/C); sem isto o precheck falha em host pt-BR
# onde a CI passa — ambiente determinístico nas duas pontas.
if (cd client && LC_ALL=C.UTF-8 npm run test:ci -- --forceExit --silent); then ok "client"; else falhou "client"; fi
fi

printf '\n'
if [[ $falhas -gt 0 ]]; then
	printf '%s%d verificação(ões) falharam — a CI falharia igual%s\n' "$vermelho" "$falhas" "$zero"
	exit 1
fi
printf '%studo verde no que este branch toca%s\n' "$verde" "$zero"
