/**
 * Formas de YAML com que revisões da #387 (Astra e Fable, rodadas 5 e 6)
 * fizeram o leitor feito à mão do sensor ler outro câmbio e FECHAR a issue de
 * margem. Cada caso parte do yaml real com um câmbio que tem de alarmar:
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
  const iModels = linhas.indexOf('models:');
  const corpoMeta = linhas.slice(1, iModels);
  const saudavel = corpoMeta.join('\n').replace('per_usd: 5.49', 'per_usd: 5.5593');
  const isca = [
    '  fx:',
    '    BRL:',
    '      per_usd: 5.5593',
    "      checked_at: '2026-12-01'",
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
      texto: ["isca: '", 'meta:', ...isca, "'", '&m meta:', ...linhas.slice(1)].join('\n'),
    },
    {
      nome: 'isca em string citada no topo e "!!str meta:"',
      tipo: 'negativa',
      texto: ["isca: '", 'meta:', ...isca, "'", '!!str meta:', ...linhas.slice(1)].join('\n'),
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
    {
      nome: 'meta renomeado: sem meta.fx',
      tipo: 'negativa',
      texto: trocar(negativa, /^meta:$/m, 'unrelated:'),
    },
  ];
  return { negativa, baixa, casos };
}

module.exports = { casosAdversarios, FX_BLOCO };
