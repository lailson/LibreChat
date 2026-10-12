#!/usr/bin/env node
/**
 * Prova do leitor da base upstream (scripts/upstream-version.cjs).
 *
 * É o ÚNICO passo ligado à label que bloqueia o CI (workflow-guard, sempre) e
 * o pre-push (quando o leitor ou esta prova mudam): a label é informativa e o
 * leitor só avisa, então um leitor que passou a aceitar qualquer coisa daria
 * verde em todo lugar e label errada na imagem. Só uma prova contra entradas
 * conhecidas mostra isso. DECISIONS #15 da skill de merge upstream.
 *
 * Cada caso monta uma árvore mínima num diretório temporário, com uma CÓPIA do
 * leitor de verdade (ele acha a raiz por __dirname), e afere código de saída,
 * stdout e CADA aviso no stderr — por motivo e por contagem: dois defeitos
 * saindo com o mesmo número já esconderam um ao outro neste repositório, e um
 * aviso a mais é tão defeito quanto um a menos.
 *
 *   node scripts/upstream-version.selftest.cjs
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const LEITOR = path.join(__dirname, 'upstream-version.cjs');
const CHART_OK = 'appVersion: "v0.8.8-rc2"';
/** Marcadores de conteúdo: o caminho vira um diretório, ou um arquivo sem leitura. */
const DIRETORIO = Symbol('diretorio');
const ILEGIVEL = Symbol('ilegivel');
// root lê arquivo com modo 000; o caso de EACCES só prova algo sem ele.
const ROOT = typeof process.getuid === 'function' && process.getuid() === 0;

function escrever(arq, conteudo, sufixo) {
  fs.mkdirSync(path.dirname(arq), { recursive: true });
  if (conteudo === DIRETORIO) return fs.mkdirSync(arq);
  if (conteudo === ILEGIVEL) {
    fs.writeFileSync(arq, `${CHART_OK}\n`);
    return fs.chmodSync(arq, 0o000);
  }
  fs.writeFileSync(arq, `${conteudo}${sufixo}`);
}
const TRAVESSIA_OK = '{"tag":"0.8.8-rc2"}';

/**
 * chart/travessia: conteúdo, ou null para ausente (padrão: os dois _OK).
 * avisos: um trecho por linha esperada no stderr, na ordem.
 */
const CASOS = [
  { nome: 'arvore boa', codigo: 0, saida: '0.8.8-rc2', avisos: [] },
  {
    nome: 'aspas simples + comentario',
    chart: "appVersion: 'v0.8.8-rc2' # upstream",
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: [],
  },
  {
    nome: 'sem aspas + comentario',
    chart: 'appVersion: v0.8.8-rc2   # bump',
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: [],
  },
  {
    nome: 'CRLF',
    chart: 'name: x\r\nappVersion: "0.8.8-rc2"\r\n',
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: [],
  },
  {
    nome: '# colado na aspa',
    chart: 'appVersion: "v0.8.8"#x',
    codigo: 3,
    saida: '',
    avisos: ['after the closing quote'],
  },
  {
    nome: 'lixo apos a aspa',
    chart: 'appVersion: "v0.8.8" extra',
    codigo: 3,
    saida: '',
    avisos: ['after the closing quote'],
  },
  {
    nome: '# colado sem aspas',
    chart: 'appVersion: v0.8.8#x',
    codigo: 3,
    saida: '',
    avisos: ['not X.Y.Z'],
  },
  {
    nome: 'chave duplicada',
    chart: 'appVersion: "v0.8.8"\nappVersion: "v0.8.9"',
    codigo: 3,
    saida: '',
    avisos: ['more than once'],
  },
  {
    nome: 'indentada nao e topo',
    chart: '  appVersion: "0.8.8"',
    codigo: 3,
    saida: '',
    avisos: ['no top-level appVersion'],
  },
  {
    nome: 'librechat-v no Chart',
    chart: 'appVersion: "librechat-v0.8.8"',
    codigo: 3,
    saida: '',
    avisos: ['not X.Y.Z'],
  },
  { nome: 'Chart ausente', chart: null, codigo: 3, saida: '', avisos: ['Chart.yaml is missing'] },
  // Coleta tudo antes de sair: Chart ruim não esconde o problema da travessia.
  {
    nome: 'Chart e travessia ruins, os dois avisam',
    chart: null,
    travessia: '{"tag":',
    codigo: 3,
    saida: '',
    avisos: ['Chart.yaml is missing', 'not valid JSON'],
  },
  {
    nome: 'divergencia so avisa',
    chart: 'appVersion: "v0.8.9"',
    codigo: 0,
    saida: '0.8.9',
    avisos: ["check the traversal's target and preMerge"],
  },
  {
    nome: 'travessia ausente',
    travessia: null,
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: ['travessia.json is missing'],
  },
  {
    nome: 'JSON invalido',
    travessia: '{"tag":',
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: ['not valid JSON'],
  },
  {
    nome: 'tag librechat-v',
    travessia: '{"tag":"librechat-v0.8.8-rc2"}',
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: ['mirrored librechat-v'],
  },
  {
    nome: 'tag com v simples',
    travessia: '{"tag":"v0.8.8-rc2"}',
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: ['carries a v prefix'],
  },
  {
    nome: 'tag numerica',
    travessia: '{"tag":88}',
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: ['no "tag" in the form'],
  },
  {
    nome: 'lab base+payload confere',
    args: ['--tag-lab=homolog-0.8.8-rc2-0.6.17'],
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: [],
  },
  {
    nome: 'lab so base confere',
    args: ['--tag-lab=homolog-0.8.8-rc2'],
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: [],
  },
  {
    nome: 'lab base+payload diverge omite',
    args: ['--tag-lab=homolog-0.8.5-rc1-0.2.12-r2'],
    codigo: 4,
    saida: '',
    avisos: ['names base 0.8.5-rc1 but helm/librechat/Chart.yaml says 0.8.8-rc2; label omitted'],
  },
  // A semente nomeia payload; lida como base, diverge e omite — sem heurística.
  {
    nome: 'semente homolog-0.4.7 omite',
    args: ['--tag-lab=homolog-0.4.7'],
    codigo: 4,
    saida: '',
    avisos: ['names base 0.4.7'],
  },
  {
    nome: 'lab sem base reconhecivel',
    args: ['--tag-lab=homolog-lab-seed'],
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: ['no recognisable'],
  },
  {
    nome: 'lab hostil com --anotar nao vira comando',
    args: ['--tag-lab=homolog-$(id)\n::error::x', '--anotar'],
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: ['::warning::the lab tag carries no recognisable'],
  },
  {
    nome: '--anotar escreve ::warning::',
    chart: 'appVersion: "v0.8.9"',
    args: ['--anotar'],
    codigo: 0,
    saida: '0.8.9',
    avisos: ['::warning::helm/librechat/Chart.yaml appVersion is 0.8.9'],
  },
  {
    nome: '--anotar com Chart inutilizavel e aviso, nao erro',
    chart: 'appVersion: "x"',
    args: ['--anotar'],
    codigo: 3,
    saida: '',
    avisos: ['::warning::helm/librechat/Chart.yaml has an appVersion'],
  },
  {
    nome: 'argumento desconhecido',
    args: ['--travessia=exigir'],
    codigo: 64,
    saida: '',
    avisos: ['usage:'],
  },
  {
    nome: 'argumento repetido',
    args: ['--anotar', '--anotar'],
    codigo: 64,
    saida: '',
    avisos: ['usage:'],
  },
  // E/S: o leitor não pode quebrar com exceção por um arquivo estranho.
  {
    nome: 'Chart e diretorio',
    chart: DIRETORIO,
    codigo: 3,
    saida: '',
    avisos: ['unreadable (EISDIR)'],
  },
  {
    nome: 'Chart ilegivel',
    chart: ILEGIVEL,
    codigo: 3,
    saida: '',
    avisos: ['unreadable (EACCES)'],
    soSemRoot: true,
  },
  {
    nome: 'travessia e diretorio',
    travessia: DIRETORIO,
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: ['travessia.json is unreadable (EISDIR)'],
  },
  // Valor: espaço dentro das aspas faz parte dele; BOM no início do arquivo não.
  {
    nome: 'espaco dentro das aspas',
    chart: 'appVersion: "v0.8.8-rc2 "',
    codigo: 3,
    saida: '',
    avisos: ['not X.Y.Z'],
  },
  {
    nome: 'BOM no inicio do Chart',
    chart: '\uFEFFappVersion: "v0.8.8-rc2"',
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: [],
  },
  // Precedência: sem base no Chart não há o que comparar com a tag de lab — sai 3, não 4.
  {
    nome: 'Chart quebrado + lab divergente sai 3',
    chart: null,
    args: ['--tag-lab=homolog-0.8.5-rc1-0.2.12'],
    codigo: 3,
    saida: '',
    avisos: ['Chart.yaml is missing'],
  },
  {
    nome: 'lab rc divergente',
    args: ['--tag-lab=homolog-0.8.8-rc1'],
    codigo: 4,
    saida: '',
    avisos: ['names base 0.8.8-rc1'],
  },
  {
    nome: 'lab payload com -rN',
    args: ['--tag-lab=homolog-0.8.8-rc2-0.6.17-r2'],
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: [],
  },
  {
    nome: 'lab payload com sufixo estranho',
    args: ['--tag-lab=homolog-0.8.8-rc2-0.6.17-foo'],
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: ['no recognisable'],
  },
  {
    nome: 'lab base com lixo colado',
    args: ['--tag-lab=homolog-0.8.8-rc2x'],
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: ['no recognisable'],
  },
  // Prerelease do semver nas grafias do upstream; o valor sai como veio.
  {
    nome: 'alpha sem numero',
    chart: 'appVersion: "v0.9.0-alpha"',
    travessia: '{"tag":"0.9.0-alpha"}',
    codigo: 0,
    saida: '0.9.0-alpha',
    avisos: [],
  },
  {
    nome: 'beta com ponto',
    chart: 'appVersion: "v0.9.0-beta.1"',
    travessia: '{"tag":"0.9.0-beta.1"}',
    codigo: 0,
    saida: '0.9.0-beta.1',
    avisos: [],
  },
  {
    nome: 'rc com ponto',
    chart: 'appVersion: "0.9.0-rc.2"',
    travessia: '{"tag":"0.9.0-rc.2"}',
    codigo: 0,
    saida: '0.9.0-rc.2',
    avisos: [],
  },
  {
    nome: 'prerelease fora da lista',
    chart: 'appVersion: "0.9.0-dev1"',
    codigo: 3,
    saida: '',
    avisos: ['not X.Y.Z'],
  },
  {
    nome: 'lab beta confere',
    chart: 'appVersion: "v0.9.0-beta.1"',
    travessia: '{"tag":"0.9.0-beta.1"}',
    args: ['--tag-lab=homolog-0.9.0-beta.1-0.7.0'],
    codigo: 0,
    saida: '0.9.0-beta.1',
    avisos: [],
  },
  {
    nome: 'lab base com -rN',
    args: ['--tag-lab=homolog-0.8.8-rc2-r3'],
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: [],
  },
  {
    nome: 'lab base estavel com -rN',
    chart: 'appVersion: "v0.8.8"',
    travessia: '{"tag":"0.8.8"}',
    args: ['--tag-lab=homolog-0.8.8-r2'],
    codigo: 0,
    saida: '0.8.8',
    avisos: [],
  },
  // Ponto sem número depois é prerelease malformada: recusada, não vira label.
  {
    nome: 'alpha com ponto sem numero',
    chart: 'appVersion: "0.9.0-alpha."',
    codigo: 3,
    saida: '',
    avisos: ['not X.Y.Z'],
  },
  {
    nome: 'beta com ponto sem numero',
    chart: 'appVersion: "0.9.0-beta."',
    codigo: 3,
    saida: '',
    avisos: ['not X.Y.Z'],
  },
  {
    nome: 'rc com ponto sem numero',
    chart: 'appVersion: "0.9.0-rc."',
    codigo: 3,
    saida: '',
    avisos: ['not X.Y.Z'],
  },
  {
    nome: 'tag rc com ponto sem numero',
    travessia: '{"tag":"0.8.8-rc."}',
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: ['no "tag" in the form'],
  },
  {
    nome: 'lab rc com ponto sem numero',
    args: ['--tag-lab=homolog-0.8.8-rc.'],
    codigo: 0,
    saida: '0.8.8-rc2',
    avisos: ['no recognisable'],
  },
  // Rede de segurança: exceção vira aviso de texto fixo e código 5, nunca pilha.
  {
    nome: 'falha interna sai 5 sem pilha',
    args: ['--anotar'],
    injetar: true,
    codigo: 5,
    saida: '',
    avisos: ['::warning::scripts/upstream-version.cjs failed internally'],
  },
];

const falhas = [];
let rodados = 0;
for (const caso of CASOS) {
  const { nome, args = [], codigo, saida, avisos } = caso;
  if (caso.soSemRoot && ROOT) continue;
  rodados += 1;
  const chart = caso.chart === undefined ? CHART_OK : caso.chart;
  const travessia = caso.travessia === undefined ? TRAVESSIA_OK : caso.travessia;
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'upstream-version-'));
  try {
    fs.mkdirSync(path.join(raiz, 'scripts'));
    const copia = path.join(raiz, 'scripts', 'upstream-version.cjs');
    fs.copyFileSync(LEITOR, copia);
    // Falha interna só existe com defeito; injetá-lo na cópia é o jeito de
    // provar que a rede de segurança segura uma exceção sem pilha no log.
    if (caso.injetar) {
      const fonte = fs.readFileSync(copia, 'utf8');
      const ancora = 'const avisos = [];';
      if (!fonte.includes(ancora)) throw new Error(`âncora de injeção sumiu do leitor: ${ancora}`);
      fs.writeFileSync(
        copia,
        fonte.replace(ancora, `throw new Error('::error::forjado'); ${ancora}`),
      );
    }
    if (chart !== null) escrever(path.join(raiz, 'helm', 'librechat', 'Chart.yaml'), chart, '\n');
    if (travessia !== null)
      escrever(path.join(raiz, 'fork-audit', 'travessia.json'), travessia, '');
    const r = spawnSync(
      process.execPath,
      [path.join(raiz, 'scripts', 'upstream-version.cjs'), ...args],
      {
        cwd: os.tmpdir(),
        encoding: 'utf8',
      },
    );
    const linhas = r.stderr.split('\n').filter(Boolean);
    const problemas = [];
    if (r.status !== codigo) problemas.push(`saiu ${r.status}, esperado ${codigo}`);
    if (r.stdout.trim() !== saida)
      problemas.push(`stdout "${r.stdout.trim()}", esperado "${saida}"`);
    // Linha a linha, na ordem: o i-ésimo aviso esperado está na i-ésima linha.
    const juntos = linhas.join('\n');
    avisos.forEach((t, i) => {
      if (!(linhas[i] || '').includes(t)) problemas.push(`linha ${i + 1} do stderr sem "${t}"`);
    });
    if (linhas.length !== avisos.length) {
      problemas.push(`${linhas.length} linha(s) no stderr, esperado ${avisos.length}`);
    }
    // Nada cru da tag de lab chega ao log, nada vira comando de erro, e
    // nenhuma pilha de exceção escapa.
    if (/^\s+at /m.test(juntos)) problemas.push('stderr com pilha de exceção');
    if (juntos.includes('$(id)') || /^::error::/m.test(juntos))
      problemas.push('stderr ecoou a tag crua ou emitiu ::error::');
    if (problemas.length) falhas.push(`${nome}: ${problemas.join('; ')}`);
  } finally {
    fs.rmSync(raiz, { recursive: true, force: true });
  }
}

if (falhas.length) {
  for (const f of falhas) console.error(`FALHOU ${f}`);
  process.exit(1);
}
const pulados = CASOS.length - rodados;
console.log(
  `upstream-version.selftest: ${rodados} provas passaram${pulados ? ` (${pulados} pulada(s) como root)` : ''}.`,
);
