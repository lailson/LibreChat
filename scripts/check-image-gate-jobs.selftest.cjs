#!/usr/bin/env node
/**
 * Prova do checker do gate de imagem (scripts/check-image-gate-jobs.cjs) e da
 * regra que o gate e o pre-push de tag aplicam (scripts/image-gate-verdict.cjs).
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

const { compare } = require('./check-image-gate-jobs.cjs');
const {
  verdictOf,
  parsePattern,
  selectRuns,
  labBranchOf,
  jobsOfPage,
  versionOf,
} = require('./image-gate-verdict.cjs');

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
recusa(
  'job com workflow reutilizável (uses:)',
  imagem(),
  `${CI}  reuso:\n    uses: ./.github/workflows/x.yml\n`,
  'reusable workflow',
);
umProblema(
  'continue-on-error no job cobrado',
  guard(
    imagem(),
    CI.replace('  build:  # nota\n', '  build:  # nota\n    continue-on-error: true\n'),
  ),
  '`build` is gated and sets continue-on-error',
);
umProblema(
  'continue-on-error num passo de job cobrado',
  guard(
    imagem(),
    CI.replace(
      "    name: 'Tests (pkg:",
      "    steps:\n      - run: x\n        continue-on-error: true\n    name: 'Tests (pkg:",
    ),
  ),
  '`flow` is gated and sets continue-on-error',
);
checa(
  'continue-on-error: false literal em job cobrado passa',
  guard(
    imagem(),
    CI.replace('  build:  # nota\n', '  build:  # nota\n    continue-on-error: false\n'),
  ).length === 0,
);
umProblema(
  'continue-on-error por expressão em job cobrado',
  guard(
    imagem(),
    CI.replace(
      '  build:  # nota\n',
      "  build:  # nota\n    continue-on-error: ${{ github.event_name == 'push' }}\n",
    ),
  ),
  '`build` is gated and sets continue-on-error',
);
checa(
  'continue-on-error em job não cobrado passa',
  guard(imagem(), CI.replace('    name: Lint\n', '    name: Lint\n    continue-on-error: true\n'))
    .length === 0,
);
const comPasso = (passo) =>
  CI.replace(
    '  build:  # nota\n',
    `  build:  # nota\n    steps:\n      - name: Test api\n        run: x\n${passo}`,
  );
umProblema(
  'if: false no passo de teste de job cobrado',
  guard(imagem(), comPasso('        if: false\n')),
  'has if: false',
);
umProblema(
  'if que estreita, fora da allowlist',
  guard(imagem(), comPasso("        if: github.ref == 'refs/heads/main'\n")),
  'step "Test api" has if:',
);
checa(
  'if: ${{ !cancelled() }} passa',
  guard(imagem(), comPasso('        if: ${{ !cancelled() }}\n')).length === 0,
);
checa('if: always() passa', guard(imagem(), comPasso('        if: always()\n')).length === 0);
checa(
  'estreitamento conhecido (Save MongoDB binary no main) passa',
  guard(
    imagem(),
    CI.replace(
      '  build:  # nota\n',
      "  build:  # nota\n    steps:\n      - name: Save MongoDB binary\n        if: github.ref == 'refs/heads/main'\n        run: x\n",
    ),
  ).length === 0,
);
const pkg = (pernas) =>
  `jobs:\n  pkgs:\n    name: 'Tests (pkg: \${{ matrix.label }})'\n    strategy:\n      matrix:\n        include:\n${pernas}`;
const listaPkg = (...ls) => imagem({ lista: ls.map((l) => `Tests (pkg: ${l})`) });
checa(
  'pernas com dir distinto e igual ao label passam',
  guard(
    listaPkg('a', 'b'),
    pkg('          - { label: a, dir: a }\n          - { label: b, dir: b }\n'),
  ).length === 0,
);
{
  const p = guard(
    listaPkg('a', 'b'),
    pkg('          - { label: a, dir: a }\n          - { label: b, dir: a }\n'),
  );
  checa(
    'duas pernas rodando o mesmo dir',
    p.length === 2 &&
      p.some((x) => x.includes('two legs run the same suite (dir a)')) &&
      p.some((x) => x.includes('leg label "b" runs dir "a"')),
    JSON.stringify(p),
  );
}
umProblema(
  'perna sem dir quando as outras têm',
  guard(listaPkg('a', 'b'), pkg('          - { label: a, dir: a }\n          - { label: b }\n')),
  'has no `dir`',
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
  ).startsWith('test/build job(s) skipped: Tests (pkg: ${{ matrix.label }})'),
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
// O conselho do "skipped" segue o tipo de tag: no main (v*) a causa é a janela
// de release, e o remédio é apagar a tag recusada; no lab, o filtro de paths.
const pulada = run(['Build (client)', 'success'], ['Tests (api)', 'skipped']);
const conselho = (tag) => verdictOf(pulada, REQ, PFX, tag).error ?? '';
checa(
  'skipped numa tag v* manda apagar a tag recusada',
  conselho('v0.7.3').includes('Delete the remote tag first') &&
    !conselho('v0.7.3').includes('paths filter'),
);
checa(
  'skipped numa tag homolog-* fala do filtro de paths, não da tag',
  conselho('homolog-0.8.8-rc3').includes('paths filter') &&
    !conselho('homolog-0.8.8-rc3').includes('Delete the remote tag'),
);
checa(
  'sem tag, o filtro de paths vem primeiro',
  conselho(undefined).indexOf('paths filter') <
    conselho(undefined).indexOf('Delete the remote tag'),
);

console.log('\n[3b] página de jobs e versão');
const muitos = Array.from({ length: 100 }, (_, i) => ({
  name: `Outro ${i}`,
  conclusion: 'success',
}));
checa(
  'obrigatório na posição 101 (página de 100) recusa',
  Boolean(
    jobsOfPage({ total_count: 101, jobs: muitos }, 7).error?.includes(
      'reports 101 jobs and returned 100',
    ),
  ),
);
checa(
  'página completa passa',
  Array.isArray(jobsOfPage({ total_count: 100, jobs: muitos }, 7).jobs),
);
const V = (tag, root = '0.7.3', api = root, client = root) => versionOf(tag, { root, api, client });
checa('v<versão> exata passa', Boolean(V('v0.7.3').ok));
checa('v<versão>-pré passa', Boolean(V('v0.7.3-alpha.0').ok));
checa('outra versão recusa', Boolean(V('v0.7.4').error?.includes('expected v0.7.3')));
checa('tag de base upstream recusa', Boolean(V('v0.8.8', 'v0.8.8').error));
checa(
  'bump parcial recusa até em tag de lab',
  Boolean(V('homolog-x', '0.7.3', '0.7.2').error?.includes('partial')),
);
checa('tag de lab não deve versão', Boolean(V('homolog-x').ok));

console.log('\n[4] seleção de runs (o que o pre-push de tag lê antes do veredito)');
const CIP = '.github/workflows/labschat-ci.yml';
const pagina = (...runs) => ({ total_count: runs.length, workflow_runs: runs });
const r = (id, conclusion, extra = {}) => ({
  id,
  conclusion,
  path: CIP,
  event: 'push',
  head_branch: 'main',
  ...extra,
});
const sel = (page, tag = 'v1.2.3') => selectRuns(page, 'abc', tag);
checa(
  'release lê só main, todas verdes',
  JSON.stringify(sel(pagina(r(1, 'success'), r(2, 'success', { head_branch: 'feat' }))).ids) ===
    '[1]',
);
checa(
  'run de pull_request e de outro workflow não contam',
  Boolean(
    sel(
      pagina(r(1, 'success', { event: 'pull_request' }), r(2, 'success', { path: 'x.yml' })),
    ).error?.startsWith('no labschat-ci push run on main'),
  ),
);
checa(
  'uma cancelada recusa',
  Boolean(sel(pagina(r(1, 'success'), r(2, 'cancelled'))).error?.includes('CANCELLED')),
);
checa(
  'uma vermelha recusa',
  Boolean(sel(pagina(r(1, 'success'), r(2, 'failure'))).error?.includes('not green')),
);
checa('uma rodando recusa', Boolean(sel(pagina(r(1, null))).error?.includes('still running')));
checa(
  'página curta recusa',
  Boolean(sel({ total_count: 2, workflow_runs: [r(1, 'success')] }).error?.includes('returned 1')),
);
const lab = (page, branch) => selectRuns(page, 'abc', 'homolog-1', branch);
checa(
  'tag de lab lê só o branch de que o commit é head',
  JSON.stringify(
    lab(
      pagina(
        r(1, 'success', { head_branch: 'merge/upstream-0.8.9' }),
        r(2, 'failure', { head_branch: 'merge/upstream-0.8.8' }),
      ),
      'merge/upstream-0.8.9',
    ).ids,
  ) === '[1]',
);
let semBranch = '';
try {
  lab(pagina(r(1, 'success', { head_branch: 'merge/upstream-0.8.9' })));
} catch (err) {
  semBranch = err.message;
}
checa(
  'tag de lab sem o branch resolvido recusa',
  semBranch.includes('needs the merge/upstream-* branch'),
);
checa(
  'lab-branch: exatamente um merge/upstream-<x>',
  labBranchOf(['main', 'merge/upstream-0.8.9', 'merge/upstream-0.8.9/x'], 'homolog-1').branch ===
    'merge/upstream-0.8.9',
);
checa(
  'lab-branch: nenhum recusa',
  Boolean(labBranchOf(['main'], 'homolog-1').error?.includes('found 0')),
);
checa(
  'lab-branch: dois recusam',
  Boolean(
    labBranchOf(['merge/upstream-0.8.8', 'merge/upstream-0.8.9'], 'homolog-1').error?.includes(
      'found 2',
    ),
  ),
);
checa(
  'release não aceita run de merge/upstream',
  Boolean(sel(pagina(r(1, 'success', { head_branch: 'merge/upstream-0.8.9' }))).error),
);

if (falhas) {
  console.log(`\n::error::check-image-gate-jobs selftest: ${falhas} caso(s) falharam`);
  process.exit(1);
}
console.log('\nOK — check-image-gate-jobs selftest');
