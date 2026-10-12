#!/usr/bin/env node
/**
 * Prova do leitor da base upstream (scripts/upstream-version.cjs).
 *
 * Roda no workflow-guard ANTES da leitura: um leitor que passou a aceitar
 * qualquer coisa daria verde na árvore e label errada na imagem, e só uma
 * prova contra entradas conhecidas mostra isso. Cada caso monta uma árvore
 * mínima num diretório temporário, com uma CÓPIA do leitor de verdade (ele
 * acha a raiz por __dirname), e afere código de saída, stdout e o motivo no
 * stderr. Asserção por motivo, não só por código: dois defeitos diferentes
 * saindo com o mesmo número já esconderam um ao outro neste repositório.
 *
 *   node scripts/upstream-version.selftest.cjs
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const LEITOR = path.join(__dirname, 'upstream-version.cjs');
const OK = '{"tag":"0.8.8-rc2"}';

/** [nome, Chart (null = ausente), travessia.json (null = ausente), args, código, stdout, trecho do stderr] */
const CASOS = [
  ['aspas duplas', 'appVersion: "v0.8.8-rc2"', null, [], 0, '0.8.8-rc2', ''],
  ['aspas simples + comentario', "appVersion: 'v0.8.8' # upstream", null, [], 0, '0.8.8', ''],
  ['sem aspas + comentario', 'appVersion: v0.8.9-rc1   # bump', null, [], 0, '0.8.9-rc1', ''],
  ['CRLF', 'name: x\r\nappVersion: "0.8.8"\r\n', null, [], 0, '0.8.8', ''],
  [
    '# colado na aspa nao e comentario',
    'appVersion: "v0.8.8"#x',
    null,
    [],
    3,
    '',
    'after the closing quote',
  ],
  ['lixo apos a aspa', 'appVersion: "v0.8.8" extra', null, [], 3, '', 'after the closing quote'],
  ['# colado sem aspas', 'appVersion: v0.8.8#x', null, [], 3, '', 'not X.Y.Z'],
  [
    'chave duplicada',
    'appVersion: "v0.8.8"\nappVersion: "v0.8.9"',
    null,
    [],
    3,
    '',
    'more than once',
  ],
  ['indentada nao e topo', '  appVersion: "0.8.8"', null, [], 3, '', 'no top-level appVersion'],
  ['librechat-v no Chart', 'appVersion: "librechat-v0.8.8"', null, [], 3, '', 'not X.Y.Z'],
  ['Chart ausente', null, null, [], 3, '', 'is missing'],
  ['travessia confere', 'appVersion: "v0.8.8-rc2"', OK, ['--travessia=exigir'], 0, '0.8.8-rc2', ''],
  [
    'divergencia so avisa',
    'appVersion: "v0.8.9"',
    OK,
    ['--travessia=exigir'],
    0,
    '0.8.9',
    'warning: ',
  ],
  [
    'travessia ausente, exigir',
    'appVersion: "0.8.8"',
    null,
    ['--travessia=exigir'],
    2,
    '',
    'is missing',
  ],
  [
    'travessia ausente, aviso',
    'appVersion: "0.8.8"',
    null,
    ['--travessia=aviso'],
    0,
    '0.8.8',
    'warning: ',
  ],
  [
    'JSON invalido, exigir',
    'appVersion: "0.8.8"',
    '{"tag":',
    ['--travessia=exigir'],
    2,
    '',
    'not valid JSON',
  ],
  [
    'tag com librechat-v',
    'appVersion: "0.8.8"',
    '{"tag":"librechat-v0.8.8"}',
    ['--travessia=exigir'],
    2,
    '',
    'mirrored tag name',
  ],
  [
    'tag numerica',
    'appVersion: "0.8.8"',
    '{"tag":88}',
    ['--travessia=exigir'],
    2,
    '',
    'no "tag" in the form',
  ],
  [
    'lab com base e payload, confere',
    'appVersion: "v0.8.8-rc2"',
    null,
    ['--tag-lab=homolog-0.8.8-rc2-0.6.17'],
    0,
    '0.8.8-rc2',
    '',
  ],
  [
    'lab com base divergente omite',
    'appVersion: "v0.8.8-rc2"',
    null,
    ['--tag-lab=homolog-0.8.5-rc1-0.2.12-r2'],
    0,
    '',
    'label omitted',
  ],
  [
    'lab so com payload avisa',
    'appVersion: "v0.8.8-rc2"',
    null,
    ['--tag-lab=homolog-0.4.7'],
    0,
    '0.8.8-rc2',
    'no recognisable',
  ],
  [
    'lab sem payload avisa',
    'appVersion: "v0.8.8-rc2"',
    null,
    ['--tag-lab=homolog-0.8.8-rc2'],
    0,
    '0.8.8-rc2',
    'no recognisable',
  ],
  [
    'lab hostil nao ecoa',
    'appVersion: "v0.8.8-rc2"',
    null,
    ['--tag-lab=homolog-$(id)::x'],
    0,
    '0.8.8-rc2',
    'no recognisable',
  ],
  [
    '--anotar',
    'appVersion: "v0.8.9"',
    OK,
    ['--travessia=aviso', '--anotar'],
    0,
    '0.8.9',
    '::warning::',
  ],
  [
    '--anotar=aviso rebaixa erro',
    'appVersion: "x"',
    null,
    ['--anotar=aviso'],
    3,
    '',
    '::warning::',
  ],
  [
    'argumento desconhecido',
    'appVersion: "0.8.8"',
    null,
    ['--travessia=alvo:main'],
    64,
    '',
    'usage:',
  ],
  ['argumento repetido', 'appVersion: "0.8.8"', null, ['--anotar', '--anotar'], 64, '', 'usage:'],
];

const falhas = [];
for (const [nome, chart, travessia, args, codigo, saida, trecho] of CASOS) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'upstream-version-'));
  try {
    fs.mkdirSync(path.join(raiz, 'scripts'));
    fs.copyFileSync(LEITOR, path.join(raiz, 'scripts', 'upstream-version.cjs'));
    if (chart !== null) {
      fs.mkdirSync(path.join(raiz, 'helm', 'librechat'), { recursive: true });
      fs.writeFileSync(path.join(raiz, 'helm', 'librechat', 'Chart.yaml'), `${chart}\n`);
    }
    if (travessia !== null) {
      fs.mkdirSync(path.join(raiz, 'fork-audit'));
      fs.writeFileSync(path.join(raiz, 'fork-audit', 'travessia.json'), travessia);
    }
    const r = spawnSync(
      process.execPath,
      [path.join(raiz, 'scripts', 'upstream-version.cjs'), ...args],
      {
        cwd: os.tmpdir(),
        encoding: 'utf8',
      },
    );
    const problemas = [];
    if (r.status !== codigo) problemas.push(`saiu ${r.status}, esperado ${codigo}`);
    if (r.stdout.trim() !== saida)
      problemas.push(`stdout "${r.stdout.trim()}", esperado "${saida}"`);
    if (trecho && !r.stderr.includes(trecho)) problemas.push(`stderr sem "${trecho}"`);
    if (!trecho && r.stderr) problemas.push(`stderr inesperado: ${r.stderr.trim()}`);
    // Nada cru da tag de lab pode chegar ao log.
    if (r.stderr.includes('$(id)') || r.stderr.includes('::x'))
      problemas.push('stderr ecoou a tag crua');
    if (problemas.length) falhas.push(`${nome}: ${problemas.join('; ')}`);
  } finally {
    fs.rmSync(raiz, { recursive: true, force: true });
  }
}

if (falhas.length) {
  for (const f of falhas) console.error(`FALHOU ${f}`);
  process.exit(1);
}
console.log(`upstream-version.selftest: ${CASOS.length} provas passaram.`);
