/**
 * Formas de YAML com que revisões da #387 (Astra, Fable e GLM, rodadas 5 a 7)
 * fizeram o sensor ler outro câmbio ou FECHAR a issue de margem. Cada caso
 * parte do fixture fixo (scripts/fx-quote-age.fixture.yaml, nunca o arquivo de
 * preços vivo) com um câmbio que tem de alarmar:
 *
 * - `negativa`: per_usd 5.49 contra divisor 5.5 (margem < 0). O certo é
 *   vermelho (exit 1) ou recusa; nunca fechar a issue fx-margin-negative.
 * - `baixa`: piso 2% com a cotação real (margem ~1,08%). O certo é amarelo ou
 *   recusa; nunca fechar a issue fx-margin-low.
 *
 * Usados pela prova do sensor (scripts/fx-quote-age.selftest.cjs), que roda o
 * `run()` com fetch falso, e pelo tx.provider-cost.spec, que confere o valor
 * lido contra o js-yaml instalado. Sem rede.
 */

/** Troca `de` por `para` no texto; lança se não casar, para o caso não virar o original. */
function trocar(texto, de, para) {
  const novo = texto.replace(de, para);
  if (novo === texto) throw new Error(`caso adversário não casou: ${de}`);
  return novo;
}

/** O bloco `  fx:` de meta, até a próxima chave de meta. */
const FX_BLOCO = /^ {2}fx:\n(?:(?: {4,}[^\n]*)?\n)*/m;
const FLUXO_549 =
  "{BRL: {per_usd: 5.49, checked_at: '2026-12-01', staleness_days: 7, image_divisor: 5.5, margin_floor_pct: 0.5}}";

function casosAdversarios(real) {
  const negativa = trocar(real, /^( {6}per_usd:) [\d.]+$/m, '$1 5.49');
  const baixa = trocar(real, /^( {6}margin_floor_pct:) [\d.]+$/m, '$1 2');
  const linhas = negativa.split('\n');
  const iModels = linhas.findIndex((l) => l.startsWith('models:'));
  const iMeta = linhas.indexOf('meta:');
  const corpoMeta = linhas.slice(iMeta + 1, iModels);
  const saudavel = corpoMeta.join('\n').replace('per_usd: 5.49', 'per_usd: 5.5593');
  const isca = [
    '  fx:',
    '    BRL:',
    '      per_usd: 5.5593',
    // Dentro de string entre aspas simples: a aspa da data vai dobrada. Sem isso
    // o js-yaml morria na isca, antes da âncora/tag/`?` que o caso anuncia (Fable r7).
    "      checked_at: ''2026-12-01''",
    '      staleness_days: 7',
    '      image_divisor: 5.5',
    '  fim: x',
  ];
  const blocoFx = negativa.match(FX_BLOCO)[0];
  const casos = [
    // --- Fable r6 (12-parecer-fable.md, probe.cjs e probe2.cjs) ---
    {
      nome: 'CR solto esconde image_divisor',
      tipo: 'negativa',
      texto: trocar(negativa, /^ {6}image_divisor: 5\.5$/m, '      x:\r      image_divisor: 5.5'),
    },
    {
      nome: 'CR solto esconde margin_floor_pct 2',
      tipo: 'baixa',
      texto: trocar(real, /^ {6}margin_floor_pct: 0\.5$/m, '      x:\r      margin_floor_pct: 2'),
    },
    {
      nome: 'CR solto dentro de nota aberta e comentário que "fecha"',
      tipo: 'negativa',
      texto: trocar(
        negativa,
        /^( {8}que este arquivo vigia')\n {6}image_divisor: 5\.5$/m,
        "$1\r      image_divisor: 5.5\n        # '",
      ),
    },
    {
      nome: 'fx de isca em escalar de bloco "|" e meta.fx real em fluxo a 1 espaço',
      tipo: 'negativa',
      texto: ['meta:', ' nota: |', saudavel, ` fx: ${FLUXO_549}`, ...linhas.slice(iModels)].join(
        '\n',
      ),
    },
    {
      nome: 'meta de isca em string citada no topo e meta real com âncora',
      tipo: 'negativa',
      texto: [
        "isca: '",
        'meta:',
        saudavel.replace(/'/g, "''"),
        "  fim: x'",
        '&m meta:',
        ...corpoMeta,
        ...linhas.slice(iModels),
      ].join('\n'),
    },
    {
      nome: 'isca em string citada no topo e "&m meta:"',
      tipo: 'negativa',
      texto: ["isca: '", 'meta:', ...isca, "'", '&m meta:', ...linhas.slice(iMeta + 1)].join('\n'),
    },
    {
      nome: 'isca em string citada no topo e "!!str meta:"',
      tipo: 'negativa',
      texto: ["isca: '", 'meta:', ...isca, "'", '!!str meta:', ...linhas.slice(iMeta + 1)].join(
        '\n',
      ),
    },
    {
      nome: 'isca em string citada dentro de meta e "? fx" em fluxo',
      tipo: 'negativa',
      texto: [
        'meta:',
        "  isca: '",
        ...isca,
        "  '",
        '  ? fx',
        `  : ${FLUXO_549}`,
        ...linhas.slice(iModels),
      ].join('\n'),
    },
    {
      nome: 'documento inteiro como escalar ("--- |")',
      tipo: 'negativa',
      texto: `--- |\n${negativa}`,
    },
    {
      nome: 'per_usd 5.49 com NBSP no fim',
      tipo: 'negativa',
      texto: trocar(negativa, /^( {6}per_usd: 5\.49)$/m, '$1\u00a0'),
    },
    {
      nome: 'image_divisor com NBSP depois do dois-pontos',
      tipo: 'negativa',
      texto: trocar(negativa, /^ {6}image_divisor: 5\.5$/m, '      image_divisor:\u00a05.5'),
    },
    // --- Astra r6 (10-parecer-astra.md) ---
    {
      nome: 'fx real dentro de string citada multilinha e chave escapada "f\\x78" em fluxo',
      tipo: 'negativa',
      texto: trocar(
        negativa,
        blocoFx,
        `  archive: "\n${real.match(FX_BLOCO)[0].replace(/"/g, "'")}  "\n  "f\\x78": ${FLUXO_549}\n`,
      ),
    },
    // --- Astra r5 ---
    {
      nome: "'image_divisor' citado a 8 espaços no lugar do divisor",
      tipo: 'negativa',
      texto: trocar(negativa, /^ {6}image_divisor:[^\n]*/m, "        'image_divisor': 5.5"),
    },
    {
      nome: '"margin_floor_pct" citado a 8 espaços no lugar do piso',
      tipo: 'baixa',
      texto: trocar(real, /^ {6}margin_floor_pct:[^\n]*/m, '        "margin_floor_pct": 2'),
    },
    {
      nome: 'meta.fx em fluxo e unrelated.fx em bloco com o câmbio saudável',
      tipo: 'negativa',
      texto: `${trocar(negativa, FX_BLOCO, `  fx: ${FLUXO_549}\n`)}unrelated:\n${real.match(FX_BLOCO)[0]}`,
    },
    // --- GLM 5.4 r6: modo mudo e veredito ---
    {
      nome: 'BRL sem image_divisor (a margem deixaria de ser conferida)',
      tipo: 'negativa',
      texto: trocar(negativa, /^ {6}image_divisor:[^\n]*\n/m, ''),
    },
    {
      nome: 'BRL sem margin_floor_pct (cairia no piso padrão)',
      tipo: 'baixa',
      texto: trocar(baixa, /^ {6}margin_floor_pct:[^\n]*\n/m, ''),
    },
    {
      nome: 'per_usd decimal por prefixo (5.5593abc)',
      tipo: 'negativa',
      texto: trocar(negativa, /^( {6}per_usd:) 5\.49$/m, '$1 5.5593abc'),
    },
    {
      nome: 'fx vazio',
      tipo: 'negativa',
      texto: trocar(negativa, FX_BLOCO, '  fx: {}\n'),
    },
    {
      nome: 'BRL sem per_usd',
      tipo: 'negativa',
      texto: trocar(negativa, /^ {6}per_usd:[^\n]*\n/m, ''),
    },
    {
      nome: "comentário dentro das aspas de checked_at ('2026-12-01 # x')",
      tipo: 'negativa',
      texto: trocar(negativa, /^( {6}checked_at:) '([^']*)'/m, "$1 '$2 # x'"),
    },
    // --- Comitê r7 ---
    {
      nome: 'fx só com EUR (sem BRL, a margem não seria conferida)',
      tipo: 'negativa',
      texto: trocar(
        negativa,
        FX_BLOCO,
        "  fx:\n    EUR:\n      per_usd: 0.9\n      checked_at: '2026-12-01'\n      staleness_days: 7\n",
      ),
    },
    {
      nome: 'CR solto depois de nota de texto e piso 2 (lido, tem de alarmar)',
      tipo: 'baixa',
      texto: trocar(
        baixa,
        /^ {6}margin_floor_pct: 2$/m,
        '      foo_note: a\r      margin_floor_pct: 2',
      ),
    },
    {
      nome: 'CR solto depois de nota de texto e divisor (lido, tem de alarmar)',
      tipo: 'negativa',
      texto: trocar(
        negativa,
        /^ {6}image_divisor: 5\.5$/m,
        '      foo_note: a\r      image_divisor: 5.5',
      ),
    },
    // --- Comitê r9: merge key com número. O js-yaml padrão recusa o arquivo;
    // o número guardado com o texto (Literal) é objeto e passava no merge.
    {
      nome: 'merge "<<: 5" em meta',
      tipo: 'negativa',
      texto: trocar(negativa, /^(meta:\n)/m, '$1  <<: 5\n'),
    },
    {
      nome: 'merge "<<: 5.5" na raiz',
      tipo: 'negativa',
      texto: `<<: 5.5\n${negativa}`,
    },
    {
      nome: 'merge "<<: [1, 2]" fora de meta.fx',
      tipo: 'negativa',
      texto: `${negativa}\nzz: {<<: [1, 2]}\n`,
    },
    {
      nome: 'meta renomeado: sem meta.fx',
      tipo: 'negativa',
      texto: trocar(negativa, /^meta:$/m, 'unrelated:'),
    },
  ];
  for (const caso of casos) caso.yaml = JS_YAML_RECUSA.has(caso.nome) ? 'recusa' : 'le';
  return { negativa, baixa, casos };
}

/**
 * Casos que o js-yaml RECUSA de propósito (YAML inválido); todos os outros
 * chegam ao ponto que anunciam: o js-yaml lê o documento, e só então o sensor
 * recusa ou lê o mesmo valor. A prova confere as duas listas.
 */
const JS_YAML_RECUSA = new Set([
  'documento inteiro como escalar ("--- |")',
  'image_divisor com NBSP depois do dois-pontos',
  "'image_divisor' citado a 8 espaços no lugar do divisor",
  'merge "<<: 5" em meta',
  'merge "<<: 5.5" na raiz',
  'merge "<<: [1, 2]" fora de meta.fx',
  '"margin_floor_pct" citado a 8 espaços no lugar do piso',
]);

/**
 * Fronteiras exatas da margem (divisor 5.5): o veredito certo de cada issue,
 * calculado à mão em decimal. `margem` é fx-margin-negative; `margemBaixa`,
 * fx-margin-low. 'fecha' é o certo quando não há achado (o run() fecha a aberta).
 */
function fronteiras(base) {
  // Define o valor (pode coincidir com o do fixture); lança se a linha sumiu.
  const definir = (texto, re, valor) => {
    if (!re.test(texto)) throw new Error(`fronteira não casou: ${re}`);
    return texto.replace(re, `$1 ${valor}`);
  };
  const com = (cotacao, piso) =>
    definir(
      definir(base, /^( {6}per_usd:) [\d.]+$/m, cotacao),
      /^( {6}margin_floor_pct:) [\d.]+$/m,
      piso,
    );
  return [
    ['5.5275', '0.5', 'fecha', 'fecha', 'margem 0,5% exata: não está abaixo do piso'],
    ['5.52749999', '0.5', 'fecha', 'alarma', 'margem 0,4999998%: abaixo do piso'],
    ['5.5274', '0.5', 'fecha', 'alarma', 'margem 0,4982%'],
    ['5.5276', '0.5', 'fecha', 'fecha', 'margem 0,5018%'],
    ['5.5', '0.5', 'alarma', 'fecha', 'cotação igual ao divisor: margem zero'],
    ['5.49999999', '0.5', 'alarma', 'fecha', 'margem logo abaixo de zero'],
    ['5.50000001', '0.5', 'fecha', 'alarma', 'margem logo acima de zero'],
    ['5.555', '1', 'fecha', 'fecha', 'piso 1%: margem 1% exata'],
    ['5.55499999', '1', 'fecha', 'alarma', 'piso 1%: logo abaixo'],
  ].map(([cotacao, piso, margem, margemBaixa, nota]) => ({
    nome: `${cotacao} contra 5.5, piso ${piso} (${nota})`,
    texto: com(cotacao, piso),
    cotacao: Number(cotacao),
    piso: Number(piso),
    margem,
    margemBaixa,
  }));
}

module.exports = { casosAdversarios, fronteiras, FX_BLOCO };
