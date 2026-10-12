#!/usr/bin/env node
/*
 * A base upstream que a árvore carrega — a label io.labschat.upstream.version
 * da imagem. DECISIONS #15 da skill de merge upstream. A label é INFORMATIVA e
 * NUNCA bloqueia CI, pre-push, release nem o build da imagem: tudo o que este
 * leitor acha sobre os dados é aviso, e mesmo um defeito dele só tira a label.
 * O que bloqueia é só a prova dele (upstream-version.selftest.cjs), no
 * workflow-guard — sensor sem dentes é o único defeito que não pode passar
 * calado, e é ela quem garante a saúde do leitor.
 *
 * FONTE: `appVersion` de helm/librechat/Chart.yaml, sem o `v`. O upstream sobe
 * esse campo em toda release (bate com a tag de 0.8.5-rc1 a 0.8.8) e ele chega
 * pelo merge sem ninguém precisar lembrar. Não se deriva a base do git: as tags
 * `librechat-v*` foram re-namespaceadas pelo mirror e o `git describe` dava
 * 0.8.7 na main com o 0.8.8-rc2 dentro.
 *
 * CONFERÊNCIAS, todas aviso, todas coletadas antes de sair:
 *   - o `tag` de fork-audit/travessia.json. Divergência é esperada às vezes (o
 *     appVersion chega atrasado pelo Renovate do upstream); a forma do arquivo
 *     naquilo que o fork-audit lê é cobrada pelo próprio fork-audit.
 *   - `--tag-lab=<tag>`: a base nomeada por `homolog-<base>` ou
 *     `homolog-<base>-<payload>[-rN]`. Divergindo do Chart, a label é OMITIDA: um
 *     dos dois está errado, e valor suspeito no artefato é pior que nenhum. A
 *     semente `homolog-0.4.7` nomeia payload, não base — é lida como base 0.4.7,
 *     diverge e omite a label. Seguro, e sem heurística para adivinhar.
 *
 * Saída: a label validada no stdout, ou nada. Avisos no stderr (`warning: …`,
 * ou `::warning::…` com --anotar), nenhum com texto cru dos arquivos nem da
 * tag: só texto fixo e valores que já passaram pela forma, porque uma linha
 * `::…` no log do runner vira comando.
 *
 * Códigos — só dizem se há label, e por que não: 0 label no stdout · 3 sem
 * label, Chart sem appVersion utilizável · 4 sem label, tag de lab diverge do
 * Chart · 64 uso. Qualquer outro (1 de exceção do node, 127 sem node) é defeito
 * do leitor: quem chama avisa e segue sem label.
 */
const fs = require('fs');
const path = require('path');

const RAIZ = path.join(__dirname, '..');
const CHART = 'helm/librechat/Chart.yaml';
const TRAVESSIA = 'fork-audit/travessia.json';
const FORMA = /^[0-9]+\.[0-9]+\.[0-9]+(-rc[0-9]+)?$/;
/**
 * `homolog-<base>` ou `homolog-<base>-<payload>[-rN]`, ancorado nas duas
 * pontas; qualquer outra forma é "base não reconhecida". A semente
 * `homolog-0.4.7` tem a forma só-base: é lida como base 0.4.7 e omite a label.
 */
const TAG_LAB =
  /^homolog-([0-9]+\.[0-9]+\.[0-9]+(?:-rc[0-9]+)?)(?:-[0-9]+\.[0-9]+\.[0-9]+(?:-r[0-9]+)?)?$/;
const USO = 'usage: upstream-version.cjs [--tag-lab=<tag>] [--anotar]';

function lerArgs(argv) {
  const opts = { tagLab: null, anotar: false };
  for (const a of argv) {
    const l = /^--tag-lab=(.+)$/s.exec(a);
    if (l && opts.tagLab === null) {
      opts.tagLab = l[1];
    } else if (a === '--anotar' && !opts.anotar) {
      opts.anotar = true;
    } else {
      process.stderr.write(`error: ${USO} (unknown or repeated argument)\n`);
      process.exit(64);
    }
  }
  return opts;
}

/**
 * O valor de `appVersion:` no topo do YAML, ou um motivo de recusa. Entre aspas
 * vale até a aspa que fecha, e depois dela só cabe comentário; sem aspas, vale
 * até o comentário. Comentário em YAML exige espaço antes do `#`. Chave
 * repetida é recusada: qual das duas a ferramenta lê depende do parser, e a
 * label não pode depender disso. Espaço DENTRO das aspas não é aparado: é parte
 * do valor, e o valor sai inválido. BOM no início do arquivo sai antes.
 */
function appVersion(texto) {
  const linhas = texto
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => /^appVersion\s*:/.test(l));
  if (linhas.length === 0) return { motivo: 'has no top-level appVersion' };
  if (linhas.length > 1) return { motivo: 'has appVersion more than once at the top level' };
  const resto = linhas[0].replace(/^appVersion\s*:/, '').trim();
  let valor;
  if (/^["']/.test(resto)) {
    const m = /^(["'])([^"']*)\1(\s+#.*)?$/.exec(resto);
    if (!m) return { motivo: 'has a quoted appVersion with something after the closing quote' };
    valor = m[2];
  } else {
    valor = resto.replace(/\s+#.*$/, '').trim();
  }
  const v = valor.replace(/^v/, '');
  return FORMA.test(v) ? { v } : { motivo: 'has an appVersion that is not X.Y.Z or X.Y.Z-rcN' };
}

/** Código do erro de E/S, só se tiver a forma de um (`ENOENT`, `EISDIR`…). */
function codigo(err) {
  return err && /^E[A-Z]+$/.test(err.code) ? err.code : 'unknown error';
}

/** { v } ou { aviso }. */
function lerChart() {
  let texto;
  try {
    texto = fs.readFileSync(path.join(RAIZ, CHART), 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return { aviso: `${CHART} is missing; no upstream label.` };
    return { aviso: `${CHART} is unreadable (${codigo(err)}); no upstream label.` };
  }
  const r = appVersion(texto);
  return r.v ? { v: r.v } : { aviso: `${CHART} ${r.motivo}; no upstream label.` };
}

/** { tag } ou { aviso }. */
function lerTravessia() {
  let texto;
  try {
    texto = fs.readFileSync(path.join(RAIZ, TRAVESSIA), 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { aviso: `${TRAVESSIA} is missing; the base was not cross-checked.` };
    }
    return {
      aviso: `${TRAVESSIA} is unreadable (${codigo(err)}); the base was not cross-checked.`,
    };
  }
  let dados;
  try {
    dados = JSON.parse(texto);
  } catch {
    return { aviso: `${TRAVESSIA} is not valid JSON; the base was not cross-checked.` };
  }
  const tag = dados && dados.tag;
  if (typeof tag === 'string' && tag.startsWith('librechat-v')) {
    return {
      aviso: `${TRAVESSIA} "tag" is the mirrored librechat-v tag name, which DECISIONS #11 and #15 forbid; write X.Y.Z or X.Y.Z-rcN.`,
    };
  }
  if (typeof tag === 'string' && tag.startsWith('v')) {
    return {
      aviso: `${TRAVESSIA} "tag" carries a v prefix; write X.Y.Z or X.Y.Z-rcN, without it.`,
    };
  }
  if (typeof tag !== 'string' || !FORMA.test(tag)) {
    return { aviso: `${TRAVESSIA} has no "tag" in the form X.Y.Z or X.Y.Z-rcN.` };
  }
  return { tag };
}

const opts = lerArgs(process.argv.slice(2));
const avisos = [];
const chart = lerChart();
const v = chart.v || null;
if (chart.aviso) avisos.push(chart.aviso);

const travessia = lerTravessia();
if (travessia.aviso) avisos.push(travessia.aviso);
if (v && travessia.tag && travessia.tag !== v) {
  avisos.push(
    `${CHART} appVersion is ${v} but ${TRAVESSIA} "tag" is ${travessia.tag}; one of them is behind (the label uses the Chart).`,
  );
}

let labDiverge = false;
if (opts.tagLab !== null) {
  const m = TAG_LAB.exec(opts.tagLab);
  if (!m) {
    avisos.push(
      'the lab tag carries no recognisable upstream base (homolog-<base> or homolog-<base>-<payload>[-rN]); the label comes from the Chart.',
    );
  } else if (v && m[1] !== v) {
    avisos.push(`the lab tag names base ${m[1]} but ${CHART} says ${v}; label omitted.`);
    labDiverge = true;
  }
}

for (const a of avisos) process.stderr.write(opts.anotar ? `::warning::${a}\n` : `warning: ${a}\n`);
if (!v) process.exit(3);
if (labDiverge) process.exit(4);
process.stdout.write(`${v}\n`);
