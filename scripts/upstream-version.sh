#!/usr/bin/env bash
# Lê a base upstream declarada em UPSTREAM_VERSION e imprime só o valor
# validado (X.Y.Z ou X.Y.Z-rcN). Ausente ou fora da forma: sai 1, com o motivo
# no stderr e nada no stdout.
#
# É o ÚNICO leitor do arquivo. O workflow-guard do labschat-ci o roda em todo
# PR e push (falha), o labschat-image o roda para a label
# io.labschat.upstream.version (avisa e segue sem label) — a mesma leitura nos
# dois lados, para o CI nunca aprovar um arquivo que a imagem não entende.
#
# A base é declarada, não derivada do git: DECISIONS #15 da skill de merge
# upstream.
#
# Tolera o que um editor costuma deixar: BOM UTF-8, CRLF, espaço nas pontas,
# linhas em branco e comentário (#). Vale a primeira linha que sobra.
#
# Uso: scripts/upstream-version.sh [arquivo]   (padrão: UPSTREAM_VERSION)
set -uo pipefail

arq="${1:-UPSTREAM_VERSION}"
forma='^[0-9]+\.[0-9]+\.[0-9]+(-rc[0-9]+)?$'

if [ ! -f "$arq" ]; then
  echo "${arq} is missing; it declares the upstream base (DECISIONS #15)." >&2
  exit 1
fi

# O conteúdo cru nunca é ecoado: uma linha começando com `::` viraria comando
# de workflow no runner.
v=$(sed -e '1s/^\xEF\xBB\xBF//' -e 's/\r$//' -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' "$arq" \
  | grep -v -e '^$' -e '^#' | head -n 1)

if [[ ! "$v" =~ $forma ]]; then
  echo "${arq}: the first non-blank, non-comment line is not X.Y.Z or X.Y.Z-rcN." >&2
  exit 1
fi

printf '%s\n' "$v"
