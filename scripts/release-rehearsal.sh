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
# Os checks, na ordem do workflow:
#   1. HEAD despeelado (tag anotada aponta o commit, não o objeto da tag);
#   2. o commit está na main (ou, para homolog-*, é head de um ramo de
#      integração merge/upstream-*);
#   3. os três manifests (root, api, client) carregam a mesma versão — bump
#      parcial é skew em qualquer tag;
#   4. se uma TAG foi dada: ela nomeia a versão que a árvore carrega, e ainda
#      NÃO existe na origin;
#   5. toda run labschat-ci de push neste SHA está verde (via gh, o mesmo
#      critério do gate: verde em TODAS, cancelada não passa);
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

# Inicializada ANTES dos ramos que a atribuem: sob `set -u`, um commit fora da
# main e sem tag homolog- deixava a variável sem valor e o script abortava na
# checagem de runs — exatamente o cenário para o qual o ensaio existe, que é
# ensaiar ANTES do merge.
ON_MAIN=nao

# --- 2. o commit está onde a release vem -------------------------------------
git fetch --quiet origin main 2>/dev/null || true
if git merge-base --is-ancestor "$SHA" origin/main; then
  ON_MAIN=ok
  check ok "commit alcançável a partir de origin/main"
elif [ -n "$TAG" ] && [[ "$TAG" == homolog-* ]]; then
  mapfile -t ramos < <(git branch -r --contains "$SHA" | grep -oE 'origin/merge/upstream-[^/]+$' || true)
  if [ "${#ramos[@]}" -eq 1 ]; then
    ON_MAIN=homolog
    check ok "head de exatamente um ramo de integração: ${ramos[0]}"
  else
    check fail "tag homolog- precisa do head de exatamente 1 ramo merge/upstream-*; achei ${#ramos[@]}"
  fi
else
  check fail "commit NÃO está na origin/main — release sai da main (faça fetch/merge antes)"
fi

# --- 3. os três manifests concordam ------------------------------------------
root_v=$(node -p "require('./package.json').version")
versoes=("$root_v")
for m in api client; do
  v=$(node -p "require('./$m/package.json').version")
  versoes+=("$v")
  [ "$v" = "$root_v" ] || check fail "$m/package.json é $v mas o root é $root_v — bump parcial"
done
[ "${versoes[1]}" = "$root_v" ] && [ "${versoes[2]}" = "$root_v" ] \
  && check ok "os três manifests carregam $root_v"

# --- 4. a tag nomeia a versão (e ainda não existe) ---------------------------
# Espelha o gate do labschat-image: tag de release do fork é v<payload> ou
# v<payload>-pré da mesma árvore. Regra EXPLÍCITA — a defesa antiga era
# acidental (coincidência de string com o "v" que o upstream carrega no
# package.json) e tags cruas de base (v0.8.x) passavam pela checagem de
# ancestralidade por nomearem merge parents da main.
if [ -n "$TAG" ]; then
  if [[ "$TAG" == homolog-* ]]; then
    check ok "tag de laboratório: não deve versão ao payload ($root_v)"
  elif [[ "$TAG" == "v$root_v" || "$TAG" == "v$root_v-"* ]]; then
    check ok "tag $TAG nomeia o payload do fork ($root_v)"
  else
    check fail "tag $TAG não é tag de release do fork: esperava v$root_v (ou v$root_v-pré da mesma árvore). Tag de base upstream nunca nomeia o payload."
  fi
  if git ls-remote --exit-code origin "refs/tags/$TAG" >/dev/null 2>&1; then
    check fail "refs/tags/$TAG JÁ existe na origin — tag é permanente, use a próxima"
  else
    check ok "refs/tags/$TAG livre na origin"
  fi
else
  printf '  --   sem TAG dada, nada de versão para conferir\n'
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

# --- 5. labschat-ci verde neste SHA ------------------------------------------
if command -v gh >/dev/null 2>&1; then
  runs=$(gh api "repos/TheCapybaraLabs/labschat/actions/runs?head_sha=$SHA&per_page=100" 2>/dev/null \
    | node -e '
      let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{
        const j=JSON.parse(d);
        const m=(j.workflow_runs||[]).filter(r=>r.path===".github/workflows/labschat-ci.yml"&&r.event==="push");
        const pend=m.filter(r=>!r.conclusion).length;
        const ruins=m.filter(r=>r.conclusion&&r.conclusion!=="success").map(r=>r.conclusion+" "+r.html_url);
        console.log(JSON.stringify({total:m.length,pend,ruins}));
      });')
  total=$(printf '%s' "$runs" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).total))')
  pend=$(printf '%s' "$runs" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).pend))')
  ruins=$(printf '%s' "$runs" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).ruins.join("\n")))')
  if [ "$total" -eq 0 ]; then
    if [ "$ON_MAIN" = ok ]; then
      check fail "nenhuma run de push do labschat-ci neste SHA — a run do push da main ainda não existe/terminou"
    else
      check fail "sem run de push neste SHA; ramos de integração rodam no push do merge/upstream-*"
    fi
  elif [ "$pend" -gt 0 ]; then
    check fail "labschat-ci ainda RODANDO neste SHA ($pend pendente) — espere e ensaie de novo"
  elif [ -n "$ruins" ]; then
    check fail "labschat-ci não-verde neste SHA:"
    printf '%s\n' "$ruins" | sed 's/^/         /'
    falhas=$((falhas + 1))
  else
    check ok "todas as $total run(s) de push do labschat-ci verdes neste SHA"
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
