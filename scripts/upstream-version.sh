#!/usr/bin/env bash
# Imprime a base upstream que a árvore carrega, lida do campo `tag` de
# fork-audit/travessia.json — o arquivo que toda travessia já atualiza para o
# fork-audit. Só sai valor validado (X.Y.Z ou X.Y.Z-rcN, sem `v` nem
# `librechat-v`); ausente, ilegível ou fora da forma: sai 1, com o motivo no
# stderr e nada no stdout.
#
# É o ÚNICO leitor da base. O workflow-guard do labschat-ci o roda em todo PR e
# push (falha), o labschat-image o roda para a label
# io.labschat.upstream.version (avisa e segue sem label) — a mesma leitura nos
# dois lados. Declarada, não derivada do git: DECISIONS #15 da skill de merge
# upstream.
#
# Com --cruzar-chart, confere também o appVersion de helm/librechat/Chart.yaml,
# que o upstream sobe a cada release e chega pelo merge sem ninguém tocar. O
# fork-audit vigia `target` e `preMerge` pela topologia, mas nada vigia `tag`:
# divergência aqui é o sinal de um `tag` esquecido. Só aviso, nunca falha.
#
# Uso: scripts/upstream-version.sh [--cruzar-chart]   (de qualquer diretório)
set -uo pipefail

cd "$(dirname "$0")/.." || exit 1

arq=fork-audit/travessia.json
chart=helm/librechat/Chart.yaml
forma='^[0-9]+\.[0-9]+\.[0-9]+(-rc[0-9]+)?$'

aviso() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    echo "::warning::$1" >&2
  else
    echo "aviso: $1" >&2
  fi
}

if [ ! -f "$arq" ]; then
  echo "${arq} is missing; it declares the upstream base (DECISIONS #15)." >&2
  exit 1
fi

# `tag` precisa ser string: um número ou null não vira texto por acidente. O
# valor cru nunca é ecoado — uma linha começando com `::` viraria comando de
# workflow no runner.
if command -v jq >/dev/null 2>&1; then
  bruto=$(jq -er '.tag | strings' "$arq" 2>/dev/null) || bruto=""
elif command -v node >/dev/null 2>&1; then
  bruto=$(node -e '
    const t = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).tag;
    if (typeof t !== "string") process.exit(1);
    process.stdout.write(t);
  ' "$arq" 2>/dev/null) || bruto=""
else
  echo "reading ${arq} needs jq or node; neither is installed." >&2
  exit 1
fi

v="${bruto#librechat-v}"
v="${v#v}"
if [[ ! "$v" =~ $forma ]]; then
  echo "${arq}: \`tag\` is missing, not a string, or not X.Y.Z / X.Y.Z-rcN." >&2
  exit 1
fi

if [ "${1:-}" = "--cruzar-chart" ]; then
  if [ ! -f "$chart" ]; then
    aviso "${chart} is missing; the upstream base ${v} was not cross-checked."
  else
    app=$(sed -n 's/^appVersion:[[:space:]]*//p' "$chart" | head -n 1 | tr -d '"'"'"' \r')
    app="${app#v}"
    if [[ ! "$app" =~ $forma ]]; then
      aviso "${chart} appVersion is not X.Y.Z / X.Y.Z-rcN; the upstream base ${v} was not cross-checked."
    elif [ "$app" != "$v" ]; then
      aviso "${arq} declares base ${v} but ${chart} appVersion says ${app}; was \`tag\` left behind by the last traversal?"
    fi
  fi
fi

printf '%s\n' "$v"
