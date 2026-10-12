#!/usr/bin/env node
/**
 * Prova do fork-audit Tier B contra duas travessias reais da história.
 *
 * Existe porque a versão anterior do Tier B foi deletada em 14/09 com base num
 * experimento que não a exercitava: comparou as árvores v0.4.2 e v0.4.7, NENHUMA
 * das quais continha a travessia 0.8.7 (as duas são anteriores ao merge
 * af890fb0b). Sem travessia nos dois lados, "perda na travessia" dá igual nos
 * dois — o 154 = 154 que serviu de veredito.
 *
 * A prova certa opõe uma travessia BOA a uma RUIM:
 *   - 0.8.7 (af890fb0b) — auditada, DECISIONS #10, deve zerar sob sua allowlist;
 *   - 0.8.8 (9c9c7cad2) — a que derrubou /d/admin, o guard do gpt-5.6, a cobrança
 *     de web search e o toolCallValues; deve acusar cada um deles NOMINALMENTE.
 *
 * Asserção por ALVO, não por contagem: um número redondo não diz se o sensor
 * pegou a coisa certa, e é a contagem agregada que já enganou uma vez.
 *
 *   node scripts/fork-audit.selftest.cjs
 */

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const AUDIT = path.join(__dirname, 'fork-audit.cjs');

/** Perdas que a travessia 0.8.8 provocou e que o sensor TEM de nomear. Cada
 *  uma foi confirmada à mão em 17/09 (ausência do símbolo na árvore inteira,
 *  e 404 medido no ar para as duas rotas). */
const ALVOS_0_8_8 = [
  ['packages/api/src/endpoints/openai/llm.ts', 'guard de sampling do gpt-5.6 (3a reincidencia)'],
  ['packages/api/src/agents/usage.ts', 'cobranca de web search hospedado'],
  ['packages/data-schemas/src/methods/index.ts', 'reexport de toolCallValues'],
  ['client/src/routes/Dashboard.tsx', 'rota /d/admin'],
  ['client/src/routes/index.tsx', 'rotas /policies'],
  ['api/server/routes/index.js', 'rota adminInvites'],
  ['api/server/utils/staticCache.js', 'cache de /assets/customization/'],
  ['Dockerfile.multi', 'gate check-sw-invariants do artefato de producao'],
  // Entrou em 17/09, depois que a revisao mostrou que o sensor NAO via esta
  // perda: `serverToolsStreaming: options.customParams?.serverToolsStreaming,`
  // e uma linha isolada no formato `chave: valor`, que nao casava nenhuma das
  // bandas. Era o unico caller do bloco de busca hospedada — com ele fora, todo
  // o caminho Maritaca restaurado em llm.ts fica inalcancavel e a busca nao e
  // cobrada. A perda mais cara da travessia era invisivel ao gate.
  ['packages/api/src/endpoints/openai/config.ts', 'caller de serverToolsStreaming'],
];

function git(...args) {
  return execFileSync('git', args, { cwd: REPO, encoding: 'utf8' }).trim();
}

function refExiste(ref) {
  return (
    spawnSync('git', ['rev-parse', '--verify', `${ref}^{commit}`], {
      cwd: REPO,
      stdio: 'ignore',
    }).status === 0
  );
}

function roda(args) {
  const r = spawnSync('node', [AUDIT, ...args], {
    cwd: REPO,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}

/** Só a seção do Tier B. Sem recortar, `includes` casaria o mesmo caminho
 *  citado na seção do Tier A — e um contrato novo para, digamos,
 *  `Dockerfile.multi` faria a asserção do Tier B passar com o Tier B cego. */
function secaoTierB(out) {
  const i = out.indexOf('## Tier B');
  return i === -1 ? '' : out.slice(i);
}

function tierB(out) {
  const m = out.match(/## Tier B — perda de conteúdo do fork: (\d+) arquivo/);
  return m ? Number(m[1]) : null;
}

const falhas = [];
function checa(nome, cond, detalhe) {
  if (cond) {
    console.log(`  ok   ${nome}`);
  } else {
    console.log(`  FALHA ${nome}${detalhe ? ` — ${detalhe}` : ''}`);
    falhas.push(nome);
  }
}

// As refs são da história do fork; sem elas a prova não roda. Falha duro em vez
// de "pular em silêncio", que é como um gate vira decoração.
const REFS = ['0912c843c', 'af890fb0b', 'a9994b049', '9c9c7cad2', 'librechat-v0.8.7'];
const faltando = REFS.filter((r) => !refExiste(r));
if (faltando.length) {
  console.error(
    `fork-audit.selftest: refs ausentes (clone raso? tags não buscadas?): ${faltando.join(', ')}`,
  );
  console.error('O workflow precisa de fetch-depth: 0 e das tags librechat-v*.');
  process.exit(2);
}

console.log('\n[1] travessia 0.8.7 (auditada) sob sua allowlist → Tier B tem de zerar');
const b87 = git('merge-base', '0912c843c', 'librechat-v0.8.7');
const r87 = roda([
  '--base',
  b87,
  '--target',
  'librechat-v0.8.7',
  '--pre-merge',
  '0912c843c',
  '--post-merge',
  'af890fb0b',
  '--allowlist',
  'fork-audit/fixtures/allowlist-0.8.7.json',
]);
checa('0.8.7 sem perda fora da allowlist', tierB(r87.out) === 0, `Tier B = ${tierB(r87.out)}`);

console.log('\n[2] travessia 0.8.8 (com perdas) → cada alvo conhecido tem de ser nomeado');
// Lê o pin de travessia.json em vez de repeti-lo: um segundo lugar com o mesmo
// SHA é um segundo lugar para envelhecer. E é SHA, não tag — `librechat-v0.8.8-rc2`
// aponta para f9f1b2fb9, que não é ancestral do pós-merge (mirror re-namespaceou).
const travessia = JSON.parse(fs.readFileSync(path.join(REPO, 'fork-audit/travessia.json'), 'utf8'));
// A prova [2] é HISTÓRICA: reproduce a travessia 0.8.8-rc2 como ela era quando
// as perdas aconteceram. Os parâmetros daquela travessia (DECISIONS #10/#12:
// preMerge a9994b049, target 8d463f44f) ficam AQUI, fixos — ler do
// travessia.json corrente envelhece a prova na primeira travessia seguinte
// (medido na travessia da stable: o eixo mudou e as acusações zeraram).
const PRE_088 = 'a9994b049';
const TARGET_088 = '8d463f44f';
const b88 = git('merge-base', PRE_088, TARGET_088);
const r88 = roda([
  '--base',
  b88,
  '--target',
  TARGET_088,
  '--pre-merge',
  PRE_088,
  '--post-merge',
  '9c9c7cad2',
]);
for (const [arquivo, oque] of ALVOS_0_8_8) {
  checa(`acusa ${arquivo}`, secaoTierB(r88.out).includes(`\`${arquivo}\``), oque);
}
checa('0.8.8 fecha VERMELHO', r88.code === 1, `exit ${r88.code}`);

console.log('\n[3] discriminação: a travessia ruim tem de acusar mais que a boa');
const semAllow87 = roda([
  '--base',
  b87,
  '--target',
  'librechat-v0.8.7',
  '--pre-merge',
  '0912c843c',
  '--post-merge',
  'af890fb0b',
]);
const n87 = tierB(semAllow87.out);
const n88 = tierB(r88.out);
// `null * 1.5 === 0`, então sem este par a comparação passaria de graça sempre
// que o relatório da rodada boa deixasse de ser parseável — a checagem de
// discriminação viraria decoração, que é o defeito que este arquivo existe para
// não repetir.
checa(
  'ambas as rodadas produziram relatório legível',
  Number.isFinite(n87) && Number.isFinite(n88) && semAllow87.code === 1 && r88.code === 1,
  `boa=${n87} (exit ${semAllow87.code}) · ruim=${n88} (exit ${r88.code})`,
);
checa(
  `ruim (${n88}) > boa (${n87}) com folga`,
  Number.isFinite(n87) && Number.isFinite(n88) && n88 > n87 * 1.5,
  `${n88} vs ${n87}`,
);

console.log('\n[4] allowlist nomeada e inexistente = exit 2, nunca silêncio');
const r404 = roda([
  '--base',
  b87,
  '--target',
  'librechat-v0.8.7',
  '--pre-merge',
  '0912c843c',
  '--post-merge',
  'af890fb0b',
  '--allowlist',
  'fork-audit/nao-existe.json',
]);
// exit 2 cobre toda falha de configuração — ref inválida, guarda de travessia,
// allowlist ilegível. Aferir só o código deixaria a prova passar pelo motivo
// errado no dia em que outra guarda disparar nesses mesmos argumentos.
checa(
  'exit 2 em allowlist ausente, pelo motivo certo',
  r404.code === 2 && /allowlist .*não existe/.test(r404.err),
  `exit ${r404.code} · stderr: ${r404.err.trim().split('\n')[0] || '(vazio)'}`,
);

console.log('\n[5] a allowlist da travessia não pode anistiar um alvo conhecido');
// Sem isto, silenciar o CI é trivial: rode --allowlist-out sobre a travessia,
// os 14 vermelhos ganham budget, o gate fica verde — e o selftest passa do
// mesmo jeito, porque nenhuma das provas acima abre o arquivo que o CI usa.
const allowProd = JSON.parse(fs.readFileSync(path.join(REPO, travessia.allowlist), 'utf8'));
// `ALVOS_0_8_8` é fixture histórica do que a travessia quebrou, não a lista do
// que segue quebrado: uma vez corrigido o alvo, o arquivo pode manter resíduo
// legítimo (o catch-all de /d/prompts em Dashboard.tsx, por exemplo, aponta para
// uma página que o upstream removeu). O que não pode é passar em SILÊNCIO —
// então exige-se ausência da allowlist ou anistia examinada, com motivo escrito.
for (const [arquivo, oque] of ALVOS_0_8_8) {
  const e = allowProd[arquivo];
  const examinado = e && e.triado === true && (e.motivo || '').length > 40;
  checa(
    `allowlist não anistia ${arquivo} às cegas`,
    !e || examinado,
    e ? `presente sem triado/motivo — ${oque}` : oque,
  );
}

console.log('\n[6] nenhuma suíte anistiada às cegas na allowlist da travessia');
// A travessia 0.8.8 passou verde porque `llm.spec.ts` e `callbacks.spec.js`
// caíram no MESMO commit que o guard do gpt-5.6 e a cobrança de web search.
// Anistiar uma suíte com `NAO TRIADO` é dispensar a prova da regressão que o
// Tier B aponta noutro arquivo.
// Do próprio sensor, não uma cópia: duplicar a regex faria esta prova envelhecer
// sozinha no dia em que o critério mudasse — o argumento que este arquivo já usa
// para não repetir o SHA do pin.
const { ARQUIVO_DE_TESTE } = require('./fork-audit.cjs');
const suitesCegas = Object.entries(allowProd).filter(
  ([f, v]) => ARQUIVO_DE_TESTE.test(f) && (v.triado !== true || /NAO TRIADO/i.test(v.motivo || '')),
);
checa(
  'allowlist não dispensa suíte sem motivo escrito',
  suitesCegas.length === 0,
  suitesCegas.map(([f]) => f).join(', '),
);

console.log('\n[7] alvo fora da árvore: Tier B pula, contratos SEGUEM conferidos');
// A tag espelhada é o erro que se vai cometer — `librechat-v0.8.8-rc2` não é
// ancestral do pós-merge. Numa versão anterior isto saía exit 0 ANTES do Tier A,
// e bastava usar a tag para o audit inteiro passar verde sem conferir nada. O
// caminho não estava coberto, e escondia também um ReferenceError.
const rTag = roda([
  '--base',
  'auto',
  '--target',
  'librechat-v0.8.8-rc2',
  '--pre-merge',
  travessia.preMerge,
  '--post-merge',
  '9c9c7cad2',
]);
// O que esta prova mede é que o Tier A CHEGOU A RODAR, não o veredito dele: o
// pós-merge aqui é um commit histórico (9c9c7cad2), e um contrato novo sobre
// código que só existe depois dele acusa com razão. Amarrar a prova ao exit 0
// fazia dela refém do conteúdo de contracts.json — foi o que aconteceu ao
// entrar o contrato de settings.ts, e a prova ficou vermelha sem que o caminho
// que ela cobre tivesse regredido. Exit 2 continua proibido: é falha de
// configuração, e significaria sair antes de conferir qualquer coisa.
checa(
  'não estoura, e roda os contratos',
  rTag.code !== 2 && /## Tier A/.test(rTag.out) && !/ReferenceError/.test(rTag.err),
  `exit ${rTag.code} · ${rTag.err.trim().split('\n').pop() || ''}`,
);
checa('avisa que o Tier B foi pulado', /Tier B pulado/.test(rTag.out), 'nota ausente do relatório');

console.log('');
if (falhas.length) {
  console.error(`fork-audit.selftest: ${falhas.length} FALHA(S) — ${falhas.join('; ')}`);
  process.exit(1);
}
console.log('fork-audit.selftest: todas as provas passaram.');
