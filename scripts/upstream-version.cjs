#!/usr/bin/env node
/*
 * A base upstream que a árvore carrega — a label io.labschat.upstream.version
 * da imagem. DECISIONS #15 da skill de merge upstream. A label é INFORMATIVA:
 * nada aqui bloqueia a main por ela.
 *
 * FONTE: `appVersion` de helm/librechat/Chart.yaml, sem o `v`. O upstream sobe
 * esse campo em toda release (bate com a tag de 0.8.5-rc1 a 0.8.8) e ele chega
 * pelo merge sem ninguém precisar lembrar. Não se deriva a base do git: as tags
 * `librechat-v*` foram re-namespaceadas pelo mirror e o `git describe` dava
 * 0.8.7 na main com o 0.8.8-rc2 dentro.
 *
 * CONFERÊNCIAS, todas aviso:
 *   - o `tag` de fork-audit/travessia.json, que a travessia já atualiza para o
 *     fork-audit. Divergência nunca falha: o appVersion pode chegar atrasado
 *     (Renovate do upstream), e reprovar a main por isso a deixaria sem saída
 *     honesta. A FORMA do arquivo é outra coisa — o fork-audit depende dele —
 *     e `--travessia=exigir` a cobra (sai 2).
 *   - `--tag-lab=<tag>`: a base nomeada por uma tag `homolog-<base>-<payload>…`.
 *     Divergindo do Chart, a label é OMITIDA (stdout vazio): um dos dois está
 *     errado, e valor suspeito no artefato é pior que nenhum. Sem base
 *     reconhecível no nome (ex. `homolog-0.4.7`, que nomeia payload), só avisa.
 *
 * Saída: a label validada no stdout (X.Y.Z ou X.Y.Z-rcN), ou nada se omitida.
 * Mensagens no stderr: `error: …`/`warning: …`, ou anotação do Actions com
 * `--anotar` (`--anotar=aviso` rebaixa tudo a `::warning::`). Nenhuma mensagem
 * carrega texto cru dos arquivos nem da tag: só texto fixo e valores que já
 * passaram pela forma, porque uma linha `::…` no log do runner vira comando.
 *
 * Códigos: 0 ok (label ou omissão) · 2 travessia.json fora da forma sob
 * `--travessia=exigir` · 3 sem base utilizável no Chart · 64 uso. Qualquer
 * outro (1 de exceção do node, 127 sem node) é defeito, e quem chama falha.
 */
const fs = require('fs');
const path = require('path');

const RAIZ = path.join(__dirname, '..');
const CHART = 'helm/librechat/Chart.yaml';
const TRAVESSIA = 'fork-audit/travessia.json';
const FORMA = /^[0-9]+\.[0-9]+\.[0-9]+(-rc[0-9]+)?$/;
/** Base reconhecida só quando seguida de payload: `homolog-0.8.5-rc1-0.2.12`. */
const TAG_LAB = /^homolog-([0-9]+\.[0-9]+\.[0-9]+(?:-rc[0-9]+)?)-[0-9]+\.[0-9]+\.[0-9]+/;
const USO =
  'usage: upstream-version.cjs [--travessia=exigir|aviso] [--tag-lab=<tag>] [--anotar[=aviso]]';

function lerArgs(argv) {
  const opts = { travessia: null, tagLab: null, anotar: null };
  for (const a of argv) {
    const t = /^--travessia=(exigir|aviso)$/.exec(a);
    const l = /^--tag-lab=(.+)$/.exec(a);
    const n = /^--anotar(=aviso)?$/.exec(a);
    if (t && opts.travessia === null) {
      opts.travessia = t[1];
    } else if (l && opts.tagLab === null) {
      opts.tagLab = l[1];
    } else if (n && opts.anotar === null) {
      opts.anotar = n[1] ? 'aviso' : 'sim';
    } else {
      process.stderr.write(`error: ${USO} (unknown or repeated argument)\n`);
      process.exit(64);
    }
  }
  return opts;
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
 * até o comentário. Comentário em YAML exige espaço antes do `#`. Chave
 * repetida é recusada: qual das duas a ferramenta lê depende do parser, e a
 * label não pode depender disso.
 */
function appVersion(texto) {
  const linhas = texto.split(/\r?\n/).filter((l) => /^appVersion\s*:/.test(l));
  if (linhas.length === 0) return { motivo: 'has no top-level appVersion' };
  if (linhas.length > 1) return { motivo: 'has appVersion more than once at the top level' };
  const resto = linhas[0].replace(/^appVersion\s*:/, '').trim();
  let valor;
  if (/^["']/.test(resto)) {
    const m = /^(["'])([^"']*)\1(\s+#.*)?$/.exec(resto);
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
    process.exit(3);
  }
  const r = appVersion(fs.readFileSync(arq, 'utf8'));
  if (!r.v) {
    emitir('error', `${CHART} ${r.motivo}.`);
    process.exit(3);
  }
  return r.v;
}

/** `tag` de travessia.json: { tag } se na forma, { forma: motivo } se não. */
function lerTravessia() {
  const arq = path.join(RAIZ, TRAVESSIA);
  if (!fs.existsSync(arq)) return { forma: `${TRAVESSIA} is missing.` };
  let dados;
  try {
    dados = JSON.parse(fs.readFileSync(arq, 'utf8'));
  } catch {
    return { forma: `${TRAVESSIA} is not valid JSON.` };
  }
  const tag = dados && dados.tag;
  // Sem prefixo, e de propósito: `librechat-v…` é o nome da tag espelhada, que
  // o mirror re-namespaceou e que a #11 e a #15 proíbem como referência.
  if (typeof tag === 'string' && /^(librechat-)?v/.test(tag)) {
    return {
      forma: `${TRAVESSIA} "tag" carries a v / librechat-v prefix, the mirrored tag name DECISIONS #11 and #15 forbid; write X.Y.Z or X.Y.Z-rcN.`,
    };
  }
  if (typeof tag !== 'string' || !FORMA.test(tag)) {
    return { forma: `${TRAVESSIA} has no "tag" in the form X.Y.Z or X.Y.Z-rcN.` };
  }
  return { tag };
}

let v = base();

if (opts.travessia) {
  const t = lerTravessia();
  if (t.forma && opts.travessia === 'exigir') {
    emitir('error', t.forma);
    process.exit(2);
  }
  if (t.forma) emitir('warning', `${t.forma} The base ${v} was not cross-checked.`);
  if (t.tag && t.tag !== v) {
    emitir(
      'warning',
      `${CHART} appVersion is ${v} but ${TRAVESSIA} "tag" is ${t.tag}; one of them is behind (the label uses the Chart).`,
    );
  }
}

if (opts.tagLab !== null) {
  const m = TAG_LAB.exec(opts.tagLab);
  if (!m) {
    emitir(
      'warning',
      'the lab tag carries no recognisable upstream base (expected homolog-<base>-<payload>); the label comes from the Chart.',
    );
  } else if (m[1] !== v) {
    emitir('warning', `the lab tag names base ${m[1]} but ${CHART} says ${v}; label omitted.`);
    v = '';
  }
}

if (v) process.stdout.write(`${v}\n`);
