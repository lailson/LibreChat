#!/usr/bin/env node
/*
 * A base upstream que a árvore carrega — a label io.labschat.upstream.version
 * da imagem. DECISIONS #15 da skill de merge upstream.
 *
 * FONTE: `appVersion` de helm/librechat/Chart.yaml. O upstream sobe esse campo
 * em toda release (bate com a tag de 0.8.5-rc1 a 0.8.8) e ele chega pelo merge
 * sem ninguém precisar lembrar. Não se deriva a base do git: as tags
 * `librechat-v*` foram re-namespaceadas pelo mirror e o `git describe` dava
 * 0.8.7 na main com o 0.8.8-rc2 dentro.
 *
 * CONFERÊNCIA (opcional): o `tag` de fork-audit/travessia.json, que a travessia
 * já atualiza para o fork-audit. O fork-audit vigia `target` e `preMerge` pela
 * topologia; nada mais vigia `tag`.
 *
 *   --travessia=falha        qualquer problema na conferência sai 2
 *   --travessia=aviso        só avisa
 *   --travessia=alvo:<ramo>  aviso se o ramo for merge/upstream-* (a travessia
 *                            em curso ainda não atualizou o arquivo), falha em
 *                            todos os outros — a main e o que mira nela
 *
 * Saída: só a base validada no stdout (X.Y.Z ou X.Y.Z-rcN, sem `v`). Mensagens
 * no stderr, uma por linha, prefixadas `error:` ou `warning:` — quem chama
 * decide a severidade (o guard do CI as vira anotação; o build da imagem rebaixa
 * tudo a aviso). Nenhuma mensagem carrega texto cru dos arquivos: só texto fixo
 * e valores que já passaram pela forma, porque uma linha começando com `::` no
 * log do runner vira comando de workflow.
 *
 * Códigos: 0 ok · 1 Chart ausente ou appVersion fora da forma · 2 conferência
 * reprovada em modo falha · 64 uso.
 */
const fs = require('fs');
const path = require('path');

const RAIZ = path.join(__dirname, '..');
const CHART = 'helm/librechat/Chart.yaml';
const TRAVESSIA = 'fork-audit/travessia.json';
const FORMA = /^[0-9]+\.[0-9]+\.[0-9]+(-rc[0-9]+)?$/;

const erro = (m) => process.stderr.write(`error: ${m}\n`);
const aviso = (m) => process.stderr.write(`warning: ${m}\n`);

function lerArgs(argv) {
  let modo = null;
  for (const a of argv) {
    const m = /^--travessia=(falha|aviso|alvo:(.+))$/.exec(a);
    if (!m || modo !== null) {
      erro(
        'usage: upstream-version.cjs [--travessia=falha|aviso|alvo:<branch>] (unknown or repeated argument)',
      );
      process.exit(64);
    }
    modo = m[2] === undefined ? m[1] : m[2].startsWith('merge/upstream-') ? 'aviso' : 'falha';
  }
  return modo;
}

/** `v0.8.8` → `0.8.8`; `librechat-v0.8.8` → `0.8.8`; null se não fecha a forma. */
function normalizar(bruto) {
  if (typeof bruto !== 'string') return null;
  const v = bruto.replace(/^librechat-v/, '').replace(/^v/, '');
  return FORMA.test(v) ? v : null;
}

/**
 * Valor escalar de `appVersion:` no topo do YAML: entre aspas (simples ou
 * duplas) vale até a aspa que fecha; sem aspas, até um ` #` de comentário.
 */
function appVersion(texto) {
  const linha = texto.split(/\r?\n/).find((l) => l.startsWith('appVersion:'));
  if (linha === undefined) return null;
  const resto = linha.slice('appVersion:'.length).trim();
  const aspas = /^(["'])(.*?)\1/.exec(resto);
  if (aspas) return aspas[2].trim();
  return resto.replace(/\s+#.*$/, '').trim();
}

function base() {
  const arq = path.join(RAIZ, CHART);
  if (!fs.existsSync(arq)) {
    erro(`${CHART} is missing; it carries the upstream base (appVersion).`);
    process.exit(1);
  }
  const v = normalizar(appVersion(fs.readFileSync(arq, 'utf8')));
  if (!v) {
    erro(`${CHART} has no appVersion in the form X.Y.Z or X.Y.Z-rcN.`);
    process.exit(1);
  }
  return v;
}

/** Devolve a mensagem do problema, ou null se travessia.json confirma a base. */
function conferir(v) {
  const arq = path.join(RAIZ, TRAVESSIA);
  if (!fs.existsSync(arq)) return `${TRAVESSIA} is missing; the base ${v} was not cross-checked.`;
  let dados;
  try {
    dados = JSON.parse(fs.readFileSync(arq, 'utf8'));
  } catch {
    return `${TRAVESSIA} is not valid JSON; the base ${v} was not cross-checked.`;
  }
  const tag = normalizar(dados && dados.tag);
  if (!tag) return `${TRAVESSIA} has no "tag" in the form X.Y.Z or X.Y.Z-rcN.`;
  if (tag !== v) {
    return `${CHART} appVersion is ${v} but ${TRAVESSIA} "tag" is ${tag}; the last traversal left one of them behind.`;
  }
  return null;
}

const modo = lerArgs(process.argv.slice(2));
const v = base();
if (modo) {
  const problema = conferir(v);
  if (problema && modo === 'falha') {
    erro(problema);
    process.exit(2);
  }
  if (problema) aviso(problema);
}
process.stdout.write(`${v}\n`);
