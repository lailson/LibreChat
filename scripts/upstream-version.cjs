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
 *   --travessia=alvo:<ref>   falha se o alvo for EXATAMENTE a main (`main`,
 *                            `origin/main`, `refs/heads/main`), aviso em
 *                            qualquer outro — merge/upstream-* (a travessia em
 *                            curso ainda não atualizou o arquivo), dev, etc.
 *
 * Mensagens no stderr, uma por linha: `error: …`/`warning: …` por padrão;
 * `--anotar` as escreve como anotação do Actions (`::error::`/`::warning::`), e
 * `--anotar=aviso` rebaixa tudo a `::warning::` — o build da imagem não se
 * queima por metadado. Nenhuma mensagem carrega texto cru dos arquivos: só
 * texto fixo e valores que já passaram pela forma, porque uma linha começando
 * com `::` no log do runner vira comando de workflow.
 *
 * Saída: só a base validada no stdout (X.Y.Z ou X.Y.Z-rcN). Códigos: 0 ok ·
 * 1 sem base utilizável no Chart · 2 conferência reprovada em modo falha · 64 uso.
 */
const fs = require('fs');
const path = require('path');

const RAIZ = path.join(__dirname, '..');
const CHART = 'helm/librechat/Chart.yaml';
const TRAVESSIA = 'fork-audit/travessia.json';
const FORMA = /^[0-9]+\.[0-9]+\.[0-9]+(-rc[0-9]+)?$/;
const USO = 'usage: upstream-version.cjs [--travessia=falha|aviso|alvo:<ref>] [--anotar[=aviso]]';

function lerArgs(argv) {
  const opts = { travessia: null, anotar: null };
  for (const a of argv) {
    const t = /^--travessia=(falha|aviso|alvo:(.+))$/.exec(a);
    const n = /^--anotar(=aviso)?$/.exec(a);
    if (t && opts.travessia === null) {
      opts.travessia = t[2] === undefined ? t[1] : ehMain(t[2]) ? 'falha' : 'aviso';
    } else if (n && opts.anotar === null) {
      opts.anotar = n[1] ? 'aviso' : 'sim';
    } else {
      process.stderr.write(`error: ${USO} (unknown or repeated argument)\n`);
      process.exit(64);
    }
  }
  return opts;
}

/** Só a main exata: `main`, `origin/main` ou `refs/heads/main`. */
function ehMain(ref) {
  return ['main', 'origin/main', 'refs/heads/main'].includes(ref);
}

const opts = lerArgs(process.argv.slice(2));

function emitir(nivel, m) {
  if (!opts.anotar) return process.stderr.write(`${nivel}: ${m}\n`);
  const anot = opts.anotar === 'aviso' || nivel === 'warning' ? 'warning' : 'error';
  process.stderr.write(`::${anot}::${m}\n`);
}

/**
 * O valor de `appVersion:` no topo do YAML, ou um motivo de recusa. Entre aspas
 * vale até a aspa que fecha, e depois dela só cabe comentário; sem aspas, vale
 * até um ` #` de comentário. Chave repetida é recusada: qual das duas a
 * ferramenta lê depende do parser, e a label não pode depender disso.
 */
function appVersion(texto) {
  const linhas = texto.split(/\r?\n/).filter((l) => /^appVersion\s*:/.test(l));
  if (linhas.length === 0) return { motivo: 'has no top-level appVersion' };
  if (linhas.length > 1) return { motivo: 'has appVersion more than once at the top level' };
  const resto = linhas[0].replace(/^appVersion\s*:/, '').trim();
  let valor;
  if (/^["']/.test(resto)) {
    const m = /^(["'])([^"']*)\1\s*(#.*)?$/.exec(resto);
    if (!m) return { motivo: 'has a quoted appVersion with something after the closing quote' };
    valor = m[2].trim();
  } else {
    valor = resto.replace(/\s+#.*$/, '').trim();
  }
  const v = valor.replace(/^v/, '');
  return FORMA.test(v) ? { v } : { motivo: 'has an appVersion that is not X.Y.Z or X.Y.Z-rcN' };
}

function base() {
  const arq = path.join(RAIZ, CHART);
  if (!fs.existsSync(arq)) {
    emitir('error', `${CHART} is missing; it carries the upstream base (appVersion).`);
    process.exit(1);
  }
  const r = appVersion(fs.readFileSync(arq, 'utf8'));
  if (!r.v) {
    emitir('error', `${CHART} ${r.motivo}.`);
    process.exit(1);
  }
  return r.v;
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
  const tag = dados && dados.tag;
  // Sem prefixo, e de propósito: `librechat-v…` é o nome da tag espelhada, que
  // o mirror re-namespaceou e que a #11 e a #15 proíbem como referência.
  if (typeof tag === 'string' && /^(librechat-)?v/.test(tag)) {
    return `${TRAVESSIA} "tag" carries a v / librechat-v prefix, the mirrored tag name DECISIONS #11 and #15 forbid; write X.Y.Z or X.Y.Z-rcN.`;
  }
  if (typeof tag !== 'string' || !FORMA.test(tag)) {
    return `${TRAVESSIA} has no "tag" in the form X.Y.Z or X.Y.Z-rcN.`;
  }
  if (tag !== v) {
    return `${CHART} appVersion is ${v} but ${TRAVESSIA} "tag" is ${tag}; the last traversal left one of them behind.`;
  }
  return null;
}

const v = base();
if (opts.travessia) {
  const problema = conferir(v);
  if (problema && opts.travessia === 'falha') {
    emitir('error', problema);
    process.exit(2);
  }
  if (problema) emitir('warning', problema);
}
process.stdout.write(`${v}\n`);
