#!/usr/bin/env bash
# Ensaio LOCAL do gate do labschat-image: tudo o que o gate vai perguntar,
# perguntado antes de queimar uma tag. Uma tag é commit permanente — o gate
# existe para que ela só nomeie código testado, e este script existe para que
# você descubra "o gate ia recusar" em segundos, não depois de 55 minutos de
# espera nem de um push de tag que não dá para desfazer sem gastar versão.
#
#   ./scripts/release-rehearsal.sh                HEAD contra os checks do gate
#   ./scripts/release-rehearsal.sh v0.2.12        ...e a tag bate com a versão
#   ./scripts/release-rehearsal.sh v0.2.12 --image   ...e a imagem builda
#
# Os checks, na ordem do workflow. Versão, branch de lab, guard, runs e jobs
# são o MESMO código do gate (scripts/image-gate-verdict.cjs e
# scripts/check-image-gate-jobs.cjs), não uma releitura dele:
#   1. HEAD despeelado (tag anotada aponta o commit, não o objeto da tag);
#   2. o commit está na main (ou, para homolog-*, é head de exatamente um
#      merge/upstream-<x>, pela mesma API que o gate usa);
#   3. versão: os três manifests carregam a mesma (bump parcial é skew em
#      qualquer tag) e, com TAG de release, ela é v<versão> ou v<versão>-pré;
#      a TAG ainda NÃO existe na origin;
#   4. o guard sobre o labschat-ci desta árvore (o gate também o roda);
#   5. as runs labschat-ci que o gate lê estão todas verdes e, em cada uma, os
#      jobs da lista estão presentes, nenhum pulado, todos success;
#   6. --image: builda a imagem exatamente como o workflow (Dockerfile.multi,
#      api-build, amd64, provenance off) SEM push, e confere os labels OCI.
#
# O que ele não ensaia: o push em si e o GHCR. Verde aqui não publica nada —
# a tag continua sendo sua.
set -uo pipefail
cd "$(dirname "$0")/.."

verde=$'\033[0;32m'; vermelho=$'\033[0;31m'; negrito=$'\033[1m'; zero=$'\033[0m'
falhas=0

TAG=''
FAZER_IMAGEM=0
for arg in "$@"; do
  case "$arg" in
    --image) FAZER_IMAGEM=1 ;;
    *) TAG=$arg ;;
  esac
done
# `npm run ci:release vX.Y.Z --image` hands the script only the tag: npm keeps
# --image as its own config and exports it. Honour that form too.
[ "${npm_config_image:-}" = true ] && FAZER_IMAGEM=1

check() { # $1 ok|fail  $2 mensagem
  if [ "$1" = ok ]; then printf '  %sok%s   %s\n' "$verde" "$zero" "$2"
  else printf '  %sFAIL%s %s\n' "$vermelho" "$zero" "$2"; falhas=$((falhas + 1)); fi
}

printf '%sEnsaio do gate de release%s  (TAG=%s)\n\n' "$negrito" "$zero" "${TAG:-nenhuma}"

# --- 1. HEAD despeelado ------------------------------------------------------
SHA=$(git rev-parse --verify HEAD^{commit})
check ok "HEAD^{commit} = ${SHA:0:9}"

# Inicializada ANTES do ramo que a atribui: sob `set -u`, um commit fora da
# main e sem tag homolog- deixava a variável sem valor e o script abortava na
# checagem de runs — exatamente o cenário para o qual o ensaio existe, que é
# ensaiar ANTES do merge.
LAB=''

# --- 2. o commit está onde a release vem -------------------------------------
git fetch --quiet origin main 2>/dev/null || true
if git merge-base --is-ancestor "$SHA" origin/main; then
  check ok "commit alcançável a partir de origin/main"
elif [ -n "$TAG" ] && [[ "$TAG" == homolog-* ]]; then
  if heads=$(gh api --paginate "repos/TheCapybaraLabs/labschat/commits/$SHA/branches-where-head" --jq '.[].name') \
    && LAB=$(printf '%s\n' "$heads" | node scripts/image-gate-verdict.cjs lab-branch "$TAG"); then
    check ok "head de exatamente um ramo de integração: $LAB"
  else
    check fail "tag homolog- precisa do head de exatamente 1 ramo merge/upstream-* (ver acima)"
  fi
else
  check fail "commit NÃO está na origin/main — release sai da main (faça fetch/merge antes)"
fi

# --- 3. versão: o mesmo modo `version` que o gate roda ---------------------
# Sem TAG, confere só o bump inteiro (a versão casa consigo mesma).
root_v=$(node -p "require('./package.json').version")
if saida=$(node scripts/image-gate-verdict.cjs version "${TAG:-v$root_v}" .); then
  if [ -n "$TAG" ]; then check ok "versão: $saida"; else check ok "versão: sem TAG, os três manifests em $root_v"; fi
else
  check fail "versão: $saida"
fi
if [ -n "$TAG" ]; then
  if git ls-remote --exit-code origin "refs/tags/$TAG" >/dev/null 2>&1; then
    check fail "refs/tags/$TAG JÁ existe na origin — tag é permanente, use a próxima"
  else
    check ok "refs/tags/$TAG livre na origin"
  fi
fi

# --- 3b. o guard sobre o labschat-ci desta árvore ---------------------------
if node scripts/check-image-gate-jobs.selftest.cjs >/dev/null && node scripts/check-image-gate-jobs.cjs; then
  check ok "labschat-ci sustenta o gate (lista, padrão, sem suíte tolerada)"
else
  check fail "o guard do gate recusa o labschat-ci desta árvore (ver acima)"
fi

# --- 4b. label da base upstream: só informa, nunca falha ---------------------
# O mesmo leitor que o labschat-image roda, com a tag ensaiada quando ela é de
# laboratório: diz se a imagem sairia com io.labschat.upstream.version e, se
# não, por quê. A label é informativa (DECISIONS #15) e não entra na conta de
# falhas — o ensaio só antecipa o que o summary do job vai dizer.
args_upstream=()
[[ "$TAG" == homolog-* ]] && args_upstream+=("--tag-lab=${TAG}")
avisos_upstream=$(mktemp)
rc_upstream=0
base_upstream=$(node scripts/upstream-version.cjs ${args_upstream[@]+"${args_upstream[@]}"} 2>"$avisos_upstream") || rc_upstream=$?
case "$rc_upstream" in
  0) printf '  --   label io.labschat.upstream.version=%s\n' "$base_upstream" ;;
  3) printf '  --   label OMITIDA: helm/librechat/Chart.yaml sem appVersion utilizável\n' ;;
  4) printf '  --   label OMITIDA: a tag de laboratório nomeia outra base que não a do Chart\n' ;;
  5) printf '  --   label OMITIDA: falha interna do leitor (a prova dele no CI devia pegar)\n' ;;
  *) printf '  --   label OMITIDA: o leitor saiu %s (defeito do leitor)\n' "$rc_upstream" ;;
esac
sed 's/^/         /' "$avisos_upstream"
rm -f "$avisos_upstream"

# --- 5. as runs e os jobs, pelo mesmo código do gate -------------------------
if command -v gh >/dev/null 2>&1; then
  env_gate=$(node scripts/check-image-gate-jobs.cjs env-of .github/workflows/labschat-image.yml)
  campo() { node -e 'process.stdout.write(String(JSON.parse(process.argv[1])[process.argv[2]]))' "$env_gate" "$1"; }
  if [[ "$TAG" == homolog-* && -z "$LAB" ]]; then
    check fail "sem o branch de lab resolvido, não há runs a ler"
  elif ! pagina=$(gh api "repos/TheCapybaraLabs/labschat/actions/runs?head_sha=$SHA&per_page=100"); then
    check fail "gh não respondeu — sem como conferir o labschat-ci neste SHA"
  elif ! ids=$(printf '%s' "$pagina" | node scripts/image-gate-verdict.cjs runs "$SHA" "${TAG:-v$root_v}" ${LAB:+"$LAB"}); then
    check fail "as runs labschat-ci deste SHA não passam no gate (ver acima)"
  else
    runs_ok=1
    for rid in $ids; do
      if ! jobs=$(gh api "repos/TheCapybaraLabs/labschat/actions/runs/$rid/jobs?per_page=100") \
        || ! printf '%s' "$jobs" | REQUIRED_JOBS="$(campo REQUIRED_JOBS)" GATED_PATTERN="$(campo GATED_PATTERN)" \
          GATE_TAG="${TAG:-v$root_v}" node scripts/image-gate-verdict.cjs verdict "$rid"; then
        runs_ok=0
      fi
    done
    if [ "$runs_ok" = 1 ]; then
      check ok "labschat-ci verde e suíte completa neste SHA"
    else
      check fail "jobs do labschat-ci não passam no gate (ver acima)"
    fi
  fi
else
  check fail "gh não instalado — o critério de run verde é o coração do gate, não dá para ensaiar sem ele"
fi

# --- 6. --image: a imagem builda como o workflow buildaria --------------------
if [ "$FAZER_IMAGEM" = 1 ]; then
  printf '\n%sBuild local da imagem (sem push)%s\n' "$negrito" "$zero"
  if docker buildx build \
      --file Dockerfile.multi --target api-build --platform linux/amd64 \
      --build-arg VITE_APP_TITLE=LabsChat \
      --label "org.opencontainers.image.revision=$SHA" \
      --label "org.opencontainers.image.version=$root_v" \
      ${base_upstream:+--label "io.labschat.upstream.version=$base_upstream"} \
      --provenance=false \
      --load -t "labschat:rehearsal-${SHA:0:9}" .; then
    check ok "imagem builda (labschat:rehearsal-${SHA:0:9})"
    docker inspect "labschat:rehearsal-${SHA:0:9}" \
      --format 'revision={{index .Config.Labels "org.opencontainers.image.revision"}} version={{index .Config.Labels "org.opencontainers.image.version"}} upstream={{index .Config.Labels "io.labschat.upstream.version"}}' \
      | sed 's/^/         /'
  else
    check fail "build da imagem falhou"
  fi
else
  # Verde aqui não diz nada sobre a imagem: que isso fique escrito.
  printf '\n  %s--%s   imagem NÃO buildada (sem --image)\n' "$negrito" "$zero"
fi

printf '\n'
if [ "$falhas" -gt 0 ]; then
  printf '%s%d check(s) do gate recusariam agora — nenhum minuto de runner foi gasto para descobrir.%s\n' "$vermelho" "$falhas" "$zero"
  exit 1
fi
printf '%sO gate aceitaria isto. A tag continua sendo sua.%s\n' "$verde" "$zero"
