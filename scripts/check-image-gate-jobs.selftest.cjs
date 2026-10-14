#!/usr/bin/env node
/**
 * Prova do checker do gate de imagem (scripts/check-image-gate-jobs.cjs).
 *
 * Um checker que passou a responder "concordam" para tudo daria verde no CI
 * para sempre, e o gate passaria a cobrar menos sem ninguém notar. Cada caso
 * afere o problema ESPERADO pelo texto, não só pela contagem: dois defeitos com
 * o mesmo número já esconderam um ao outro neste repositório.
 *
 * As fixtures têm a forma real dos dois workflows: `REQUIRED_JOBS: |` como
 * escalar em bloco, GATED_PATTERN entre aspas simples, perna de matriz nos
 * estilos flow e bloco, e comentário no fim da linha.
 *
 *   node scripts/check-image-gate-jobs.selftest.cjs
 */

const { compare, verdictOf, parsePattern } = require('./check-image-gate-jobs.cjs');

let falhas = 0;
function checa(nome, cond, detalhe) {
  if (cond) {
    console.log(`  ok    ${nome}`);
  } else {
    falhas++;
    console.log(
      `::error::check-image-gate-jobs selftest: ${nome}${detalhe ? ` — ${detalhe}` : ''}`,
    );
  }
}

const imagem = ({
  lista = ['Build (client)', 'Tests (pkg: a)', 'Tests (blk b)'],
  padrao = "'^Tests |^Build '",
} = {}) => `jobs:
  gate:
    steps:
      - name: labschat-ci passed on this commit
        env:
          GH_TOKEN: x
          GATED_PATTERN: ${padrao}
          REQUIRED_JOBS: |
${lista.map((n) => `            ${n}`).join('\n')}
        run: |
          echo gate
`;

const CI = `jobs:
  build:  # nota
    name: Build (client)  # nota
  flow:
    name: 'Tests (pkg: \${{ matrix.label }})'
    strategy:
      matrix:
        include:
          - { label: a, dir: a }
  block:
    name: Tests (blk \${{ matrix.label }})
    strategy:
      matrix:
        include:
          - label: b  # nota
            dir: b
  lint:
    name: Lint
`;

/** Problemas do guard, ou a mensagem do erro que ele lançou. */
function guard(img, ci) {
  try {
    return compare(img, ci).problems;
  } catch (err) {
    return [`THROW ${err.message}`];
  }
}
function umProblema(nome, problemas, trecho) {
  checa(nome, problemas.length === 1 && problemas[0].includes(trecho), JSON.stringify(problemas));
}

console.log('[1] guard: lista x labschat-ci');
checa(
  'fixture real concorda',
  guard(imagem(), CI).length === 0,
  JSON.stringify(guard(imagem(), CI)),
);
umProblema(
  'perna em bloco fora da lista é exigida',
  guard(imagem({ lista: ['Build (client)', 'Tests (pkg: a)'] }), CI),
  '"Tests (blk b)", missing from REQUIRED_JOBS',
);
umProblema(
  'lista nomeia job que o CI não tem',
  guard(imagem({ lista: ['Build (client)', 'Tests (pkg: a)', 'Tests (blk b)', 'Tests (x)'] }), CI),
  '"Tests (x)", which labschat-ci.yml does not define',
);
umProblema(
  'item duplicado na lista',
  guard(
    imagem({ lista: ['Build (client)', 'Tests (pkg: a)', 'Tests (blk b)', 'Tests (blk b)'] }),
    CI,
  ),
  'lists more than once: Tests (blk b)',
);
umProblema(
  'padrão estreitado sem mexer na lista',
  guard(imagem({ padrao: "'^Tests '" }), CI),
  '"Build (client)", which GATED_PATTERN does not match',
);
umProblema(
  'padrão alargado sem mexer na lista',
  guard(imagem({ padrao: "'^Tests |^Build |^Lint'" }), CI),
  '"Lint", missing from REQUIRED_JOBS',
);
umProblema(
  'dois jobs com o mesmo nome cobrado',
  guard(imagem(), `${CI}  build2:\n    name: Build (client)\n`),
  'same gated name twice: Build (client)',
);

console.log('\n[2] guard: formatos que ele recusa em vez de adivinhar');
function recusa(nome, img, ci, trecho) {
  const p = guard(img, ci);
  checa(
    nome,
    p.length === 1 && p[0].startsWith('THROW') && p[0].includes(trecho),
    JSON.stringify(p),
  );
}
recusa(
  'padrão com regex de verdade',
  imagem({ padrao: "'^(Tests|Build) '" }),
  CI,
  'GATED_PATTERN must be',
);
recusa('padrão sem âncora', imagem({ padrao: "'Tests '" }), CI, 'GATED_PATTERN must be');
recusa(
  'padrão ausente',
  imagem().replace(/ {10}GATED_PATTERN.*\n/, ''),
  CI,
  'GATED_PATTERN must be',
);
recusa('lista ausente', imagem().replace('REQUIRED_JOBS: |', 'OUTRA: |'), CI, 'found 0');
const matriz = (corpo, nome = "'Tests (m ${{ matrix.os }})'") =>
  `jobs:\n  m:\n    name: ${nome}\n    strategy:\n      matrix:\n${corpo}`;
recusa(
  'eixos misturados com include',
  imagem(),
  matriz('        os: [a]\n        include:\n          - { os: b }\n'),
  'mixes axes',
);
recusa(
  'exclude com chave fora dos eixos',
  imagem(),
  matriz('        os: [a, b]\n        exclude:\n          - { node: 1 }\n'),
  '`exclude` must',
);
recusa(
  'eixo com valor objeto',
  imagem(),
  matriz('        os:\n          - { name: a }\n'),
  'axis `os`',
);
recusa(
  'job de matriz sem nome',
  imagem(),
  'jobs:\n  m:\n    strategy:\n      matrix:\n        os: [a]\n',
  'does not use the matrix',
);
recusa(
  'nome de matriz sem expressão',
  imagem(),
  matriz('        os: [a]\n', 'Tests (m)'),
  'does not use the matrix',
);
recusa(
  'expressão que não é matrix',
  imagem(),
  'jobs:\n  t:\n    name: Tests (${{ github.ref }})\n',
  'cannot resolve',
);
checa(
  'eixos simples com exclude expandem',
  guard(
    imagem({ lista: ['Tests (m a)', 'Build (client)', 'Tests (pkg: a)', 'Tests (blk b)'] }),
    `${CI}${matriz('        os: [a, b]\n        exclude:\n          - { os: b }\n').replace('jobs:\n', '')}`,
  ).length === 0,
);

console.log('\n[3] veredito de uma run (o que o gate e o pre-push de tag aplicam)');
const REQ = ['Build (client)', 'Tests (api)', 'Tests (pkg: a)'];
const PFX = parsePattern('^Tests |^Build ');
const run = (...jobs) => jobs.map(([name, conclusion]) => ({ name, conclusion }));
const verde = run(
  ['Build (client)', 'success'],
  ['Tests (api)', 'success'],
  ['Tests (pkg: a)', 'success'],
  ['Lint', 'skipped'],
);
checa(
  'run completa passa',
  Boolean(verdictOf(verde, REQ, PFX).ok),
  JSON.stringify(verdictOf(verde, REQ, PFX)),
);
const erro = (jobs) => verdictOf(jobs, REQ, PFX).error ?? '';
checa(
  'matriz pulada é "skipped", não "missing"',
  erro(
    run(
      ['Build (client)', 'success'],
      ['Tests (api)', 'success'],
      ['Tests (pkg: ${{ matrix.label }})', 'skipped'],
    ),
  ).startsWith('suite(s) skipped by the paths filter: Tests (pkg: ${{ matrix.label }})'),
);
checa(
  'job vermelho é nomeado',
  erro(
    run(['Build (client)', 'success'], ['Tests (api)', 'failure'], ['Tests (pkg: a)', 'success']),
  ).includes('Tests (api) (failure)'),
);
checa(
  'só o Build verde é "missing"',
  erro(run(['Build (client)', 'success'])).startsWith(
    'missing required job(s): Tests (api), Tests (pkg: a)',
  ),
);
checa(
  'Tests fora da lista também é cobrado',
  erro([...verde, { name: 'Tests (e2e)', conclusion: 'skipped' }]).includes('Tests (e2e)'),
);
checa('lista vazia recusa', Boolean(verdictOf(verde, [], PFX).error));

if (falhas) {
  console.log(`\n::error::check-image-gate-jobs selftest: ${falhas} caso(s) falharam`);
  process.exit(1);
}
console.log('\nOK — check-image-gate-jobs selftest');
