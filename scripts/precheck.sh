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

# --- tags (release e lab): a regra do gate de imagem, antes do push ----------
# Cada tentativa recusada pelo gate queima run, e uma tag recusada pode queimar
# o número de versão; a v0.4.0 foi empurrada quatro vezes contra CI vermelho.
# Só protege quem usa o hook; o gate continua sendo a última linha. Sem gh
# autenticado, falha FECHADO: quem empurra tag às 3h sem gh é exatamente o
# cenário desta guarda.
#
# O hook entrega `nome@sha`: a ref de DESTINO e o SHA local que o git passa,
# então `git push origin main:refs/tags/homolog-x` também é conferido.
#
# Tudo vem do COMMIT DA TAG, não da árvore de trabalho: os scripts da regra
# (image-gate-verdict.cjs, o guard e a prova dele), os dois workflows e os três
# package.json — é o que o gate daquela tag vai rodar. Na ordem do gate:
#   1. a versão (bump inteiro; release = v<versão> ou v<versão>-pré);
#   2. release: o commit é ancestral de origin/main (após um fetch);
#   3. o guard sobre o labschat-ci daquele commit — também roda no gate,
#      porque dentro do próprio labschat-ci ele pode ser silenciado;
#   4. lab: o commit é head de exatamente um merge/upstream-<x>;
#   5. as runs que o gate lê, todas verdes, e em cada uma os jobs da lista
#      presentes, nenhum pulado, todos success.
#
# Tag num commit anterior a esses scripts é RECUSADA aqui, de propósito (falha
# fechada): não há regra da tag para conferir. O gate daquela tag é o antigo,
# que roda do mesmo jeito. Para passar: corte a tag num commit que já tenha
# scripts/image-gate-verdict.cjs; se for mesmo preciso publicar o commit
# antigo, `git push --no-verify` pula só este hook — o gate continua sendo a
# última linha.
if [[ -n ${PUSHED_TAGS:-} ]]; then
	titulo 'Tags (release e lab) passam na regra do gate de imagem'
	regra=$(mktemp -d)
	trap 'rm -rf "$regra"' EXIT
	campo() { node -e 'process.stdout.write(String(JSON.parse(process.argv[1])[process.argv[2]]))' "$1" "$2"; }
	for entrada in ${PUSHED_TAGS}; do
		nome=${entrada%@*}
		sha=$(git rev-parse --verify --quiet "${entrada##*@}^{commit}" 2>/dev/null) || {
			falhou "$nome: ${entrada##*@} não resolve para commit"
			continue
		}
		rm -rf "${regra:?}"/*
		mkdir -p "$regra/scripts" "$regra/.github/workflows" "$regra/api" "$regra/client"
		faltou=''
		for f in scripts/image-gate-verdict.cjs scripts/check-image-gate-jobs.cjs scripts/check-image-gate-jobs.selftest.cjs \
			.github/workflows/labschat-image.yml .github/workflows/labschat-ci.yml \
			package.json api/package.json client/package.json; do
			git show "$sha:$f" >"$regra/$f" 2>/dev/null || faltou="$f"
		done
		if [[ -n $faltou ]]; then
			falhou "$nome: ${sha:0:9} não tem $faltou — anterior à regra do gate; ver o comentário acima para como passar"
			continue
		fi
		v="$regra/scripts/image-gate-verdict.cjs"
		if ! node "$v" version "$nome" "$regra"; then
			falhou "$nome: a versão não bate (ver acima)"
			continue
		fi
		if [[ $nome == v* ]]; then
			if ! git fetch --quiet origin main; then
				falhou "$nome: git fetch origin main falhou — sem como conferir que ${sha:0:9} está na main"
				continue
			fi
			if ! git merge-base --is-ancestor "$sha" origin/main; then
				falhou "$nome: ${sha:0:9} não está na origin/main — release sai da main"
				continue
			fi
		fi
		# O guard usa js-yaml; as cópias moram fora do repo, então o
		# node_modules daqui vai por NODE_PATH.
		if ! NODE_PATH="$PWD/node_modules" node "$regra/scripts/check-image-gate-jobs.selftest.cjs" >/dev/null \
			|| ! NODE_PATH="$PWD/node_modules" node "$regra/scripts/check-image-gate-jobs.cjs"; then
			falhou "$nome: o labschat-ci de ${sha:0:9} não sustenta o gate (ver acima)"
			continue
		fi
		if ! env_gate=$(NODE_PATH="$PWD/node_modules" node "$regra/scripts/check-image-gate-jobs.cjs" env-of "$regra/.github/workflows/labschat-image.yml"); then
			printf '%s\n' "$env_gate"
			falhou "$nome: não deu para ler REQUIRED_JOBS/GATED_PATTERN do labschat-image.yml da tag"
			continue
		fi
		lista=$(campo "$env_gate" REQUIRED_JOBS)
		padrao=$(campo "$env_gate" GATED_PATTERN)
		lab=''
		if [[ $nome == homolog-* ]]; then
			if ! heads=$(gh api --paginate "repos/TheCapybaraLabs/labschat/commits/$sha/branches-where-head" --jq '.[].name'); then
				falhou "$nome: gh não respondeu (branches-where-head) — sem como achar o branch de lab de ${sha:0:9}"
				continue
			fi
			if ! lab=$(printf '%s\n' "$heads" | node "$v" lab-branch "$nome"); then
				falhou "$nome: ${sha:0:9} não é head de um único merge/upstream-* (ver acima)"
				continue
			fi
		fi
		# stderr do gh à mostra: sem ele, um 401 ou um rate limit viram só
		# "não respondeu".
		if ! pagina=$(gh api "repos/TheCapybaraLabs/labschat/actions/runs?head_sha=$sha&per_page=100"); then
			falhou "$nome: gh não respondeu — sem como conferir o labschat-ci em ${sha:0:9}"
			continue
		fi
		if ! ids=$(printf '%s' "$pagina" | node "$v" runs "$sha" "$nome" ${lab:+"$lab"}); then
			falhou "$nome: as runs de ${sha:0:9} não passam no gate de imagem (ver acima)"
			continue
		fi
		tag_ok=1
		for rid in $ids; do
			if ! jobs=$(gh api "repos/TheCapybaraLabs/labschat/actions/runs/$rid/jobs?per_page=100"); then
				falhou "$nome: não deu para listar os jobs da run $rid"
				tag_ok=0
				continue
			fi
			# Lista e padrão só no ambiente desta chamada, sem export.
			if ! printf '%s' "$jobs" | REQUIRED_JOBS="$lista" GATED_PATTERN="$padrao" GATE_TAG="$nome" node "$v" verdict "$rid"; then
				falhou "$nome: a run $rid não passa no gate de imagem (ver acima)"
				tag_ok=0
			fi
		done
		[[ $tag_ok == 1 ]] && ok "$nome: versão, ${lab:-main}, guard, runs e jobs como o gate em ${sha:0:9}"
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
# do leitor — e aqui só quando o leitor ou a prova mudaram; o job `changes` do
# CI e o local-ci a rodam sempre. Sem `grep -q`: sob pipefail, a saída precoce mata
# o printf de SIGPIPE e um casamento vira "não casou" (ver ci-paths.sh).
if printf '%s\n' "${alterados[@]}" | grep '^scripts/upstream-version' >/dev/null; then
	titulo 'Prova do leitor da base upstream'
	if node scripts/upstream-version.selftest.cjs >/dev/null; then ok 'upstream-version (prova)'; else falhou 'upstream-version (prova)'; fi
fi

# Vigia da fila: só quando o vigia ou a prova mudaram; o job `changes` do CI
# e o local-ci a rodam sempre.
if printf '%s\n' "${alterados[@]}" | grep '^scripts/queue-watch' >/dev/null; then
	titulo 'Prova do vigia da fila'
	if node scripts/queue-watch.selftest.cjs >/dev/null; then ok 'queue-watch (prova)'; else falhou 'queue-watch (prova)'; fi
fi

# Sensor da cotação: só quando o sensor ou a prova mudaram; o job `changes`
# do CI e o local-ci a rodam sempre.
if printf '%s\n' "${alterados[@]}" | grep -E '^scripts/(fx-quote-age|vendor/js-yaml/)' >/dev/null; then
	titulo 'Prova do sensor da cotação'
	if node --test scripts/fx-quote-age.selftest.cjs >/dev/null; then ok 'fx-quote-age (prova)'; else falhou 'fx-quote-age (prova)'; fi
fi

# Sentinelas (labschat-sentinelas.yml): só quando o script, a lib, as
# fixtures, a prova, o smoke-url, o browser-smoke ou o lib do smoke (de que a
# lib dos sentinelas depende) mudaram; o job `changes` do CI
# e o local-ci a rodam sempre. Sem navegador.
if printf '%s\n' "${alterados[@]}" | grep -E '^scripts/(sentinelas|smoke-url|browser-smoke|lib/sentinelas|lib/smoke)' >/dev/null; then
	titulo 'Prova dos sentinelas'
	if node scripts/sentinelas.selftest.cjs >/dev/null; then ok 'sentinelas (prova)'; else falhou 'sentinelas (prova)'; fi
fi

# Abertura do seletor de anexo do browser-smoke (incidente 2026-10-13) e a
# metade dos sentinelas que roda na página: só quando o smoke ou um dos libs
# dele mudaram. Abre chromium, ~20s; o cache local do
# playwright já o tem. O stdout (um bloco por caso) vai fora; o stderr fica, e
# é nele que a prova lista cada falha com o nome do caso.
if printf '%s\n' "${alterados[@]}" | grep -E '^scripts/(browser-smoke|lib/smoke|lib/sentinelas)' >/dev/null; then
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
  # dbPaths do mongod em disco, num diretório desta run (task #397): este hook
  # roda no mesmo host dos runners, onde /tmp é tmpfs.
  . scripts/lib/mongo-tmpdir.sh
  mongo_tmpdir precheck || exit 1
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
