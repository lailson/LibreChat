#!/usr/bin/env node
/**
 * Prova do sensor semanal da cotação (scripts/fx-quote-age.cjs).
 *
 * O sensor só fala quando a cotação venceu, então um sensor que passou a
 * calar parece cotação em dia. Prova a leitura do yaml real, a régua da idade
 * e o relato na issue com um `fetch` falso que serve respostas por rota exata:
 * rota não prevista reprova o caso. Sem rede.
 *
 *   node --test scripts/fx-quote-age.selftest.cjs
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ISSUE_LABEL,
  MARGIN_ISSUE_LABEL,
  LOW_MARGIN_ISSUE_LABEL,
  UNREADABLE_ISSUE_LABEL,
  FOLGA_SENSOR_DIAS,
  MARGEM_PISO_PADRAO_PCT,
  CASAS_FX,
  DOMINIO_FX,
  readFx,
  staleQuotes,
  marginAlerts,
  reportIssue,
  reportMarginIssue,
  reportLowMarginIssue,
  reportUnreadable,
  exitCode,
  run,
} = require('./fx-quote-age.cjs');
const { casosAdversarios, fronteiras } = require('./fx-quote-age.casos.cjs');
const yaml = require('./vendor/js-yaml/js-yaml.js');

const TABELA = path.join(__dirname, '..', 'pricing', 'provider-costs.yaml');
/**
 * Fixture FIXO (cotação 5.5593, divisor 5.5, piso 0.5, checked_at 2026-12-01):
 * os controles não dependem da cotação viva, que muda toda semana. Do arquivo
 * de preços a prova só exige que seja legível (Fable, r7 da #387).
 */
const FIXTURE = path.join(__dirname, 'fx-quote-age.fixture.yaml');
const WORKFLOW = path.join(__dirname, '..', '.github', 'workflows', 'labschat-fx-quote-age.yml');
const REPO = 'acme/repo';
const BASE = `https://api.github.com/repos/${REPO}`;
const LISTA = `GET ${BASE}/issues?state=open&labels=${ISSUE_LABEL}&per_page=10`;
const MARGEM_LISTA = `GET ${BASE}/issues?state=open&labels=${MARGIN_ISSUE_LABEL}&per_page=10`;
const MARGEM_BAIXA_LISTA = `GET ${BASE}/issues?state=open&labels=${LOW_MARGIN_ISSUE_LABEL}&per_page=10`;
const ILEGIVEL_LISTA = `GET ${BASE}/issues?state=open&labels=${UNREADABLE_ISSUE_LABEL}&per_page=10`;
/** Só os campos da margem: a régua da margem não lê data, então nenhum relógio entra aqui. */
const cambio = (per_usd, extra = {}) => ({ BRL: { per_usd, image_divisor: 5.5, ...extra } });
/**
 * Troca no texto do yaml SÓ a partir da linha `    BRL:`: com outra moeda antes
 * no bloco fx, um replace pela primeira ocorrência editaria a moeda errada.
 */
function noBRL(texto, padrao, troca) {
  const i = texto.search(/^ {4}BRL:/m);
  assert.ok(i >= 0, 'yaml sem a moeda BRL');
  return texto.slice(0, i) + texto.slice(i).replace(padrao, troca);
}
const linha = (checked_at) => ({ BRL: { per_usd: 5.9, checked_at, staleness_days: 7 } });

/** fetch falso: `rotas` mapeia "MÉTODO url" → [status, corpo]; registra as chamadas. */
function fakeFetch(rotas) {
  const chamadas = [];
  const impl = async (url, { method, body }) => {
    const chave = `${method} ${url}`;
    chamadas.push({ chave, body: body ? JSON.parse(body) : undefined });
    if (!(chave in rotas)) throw new Error(`rota não prevista: ${chave}`);
    const [status, corpo] = rotas[chave];
    return { ok: status < 400, status, json: async () => corpo };
  };
  return { impl, chamadas };
}

// Só LEGÍVEL: nada sobre a margem ou a idade da cotação de hoje, que mudam toda
// semana e não podem deixar vermelho o job changes de toda PR.
test('o arquivo de preços real é legível pelo esquema (sem conferir se está saudável)', () => {
  const fx = readFx(fs.readFileSync(TABELA, 'utf8'));
  assert.ok('BRL' in fx);
  assert.deepEqual(Object.keys(fx.BRL).sort(), [
    'checked_at',
    'image_divisor',
    'margin_floor_pct',
    'per_usd',
    'staleness_days',
  ]);
});

// A régua conta até o FIM do dia UTC e dá FOLGA_SENSOR_DIAS além de
// staleness_days: o cron é semanal, então conferida numa segunda ela ainda
// vale na segunda seguinte (7,99d) e vence na rodada depois dessa.
test('com 7 dias e a folga, conferida no dia 16 vale até o dia 23 inteiro', () => {
  assert.equal(FOLGA_SENSOR_DIAS, 1);
  assert.deepEqual(staleQuotes(linha('2026-11-16'), Date.parse('2026-11-23T23:59:00Z')), []);
  assert.deepEqual(staleQuotes(linha('2026-11-16'), Date.parse('2026-11-24T00:01:00Z')), [
    'BRL: cotação de 8d (checked_at 2026-11-16, vence em 7d + 1d de folga do sensor)',
  ]);
});

// O caso que a régua sem folga errava: cron de segunda (11:23 UTC) contra a
// cotação conferida na segunda anterior dava 7,99d > 7 e abria issue toda semana.
test('segunda→segunda com checked_at da segunda anterior NÃO vence', () => {
  const cronSegunda = Date.parse('2026-11-30T11:23:00Z');
  assert.equal(new Date(cronSegunda).getUTCDay(), 1);
  assert.deepEqual(staleQuotes(linha('2026-11-23'), cronSegunda), []);
  // Duas semanas sem renovar: aí vence.
  assert.equal(staleQuotes(linha('2026-11-23'), Date.parse('2026-12-07T11:23:00Z')).length, 1);
});

// Renovar no dia do alerta: o push na main que muda o yaml roda o sensor de
// novo (gatilho `push` do workflow) e a issue fecha ali, não na semana seguinte.
test('renovação no dia do alerta fecha a issue na rodada do push', async () => {
  const alerta = Date.parse('2026-12-07T11:23:00Z');
  assert.equal(staleQuotes(linha('2026-11-23'), alerta).length, 1);
  const push = Date.parse('2026-12-07T15:00:00Z');
  const vencidas = staleQuotes(linha('2026-12-07'), push);
  assert.deepEqual(vencidas, []);
  const { impl } = fakeFetch({
    [LISTA]: [200, [{ number: 9 }]],
    [`POST ${BASE}/issues/9/comments`]: [201, {}],
    [`PATCH ${BASE}/issues/9`]: [200, {}],
  });
  assert.equal(
    await reportIssue({ vencidas, repo: REPO, token: 't', fetchImpl: impl }),
    'fechou #9',
  );
});

// O workflow é a outra metade dessa prova: sem o gatilho `push` com o yaml no
// filtro, a renovação só fecha a issue no cron seguinte; sem `concurrency`, o
// cron e um push simultâneos abrem duas issues.
test('o workflow roda no push da main que muda o yaml, sem rodadas paralelas', () => {
  const wf = fs.readFileSync(WORKFLOW, 'utf8');
  assert.match(
    wf,
    /^ {2}push:\n {4}branches: \[main\]\n {4}paths:\n {6}- 'pricing\/provider-costs\.yaml'\n/m,
  );
  assert.match(wf, /^concurrency:\n {2}group: fx-quote-age\n {2}cancel-in-progress: false\n/m);
});

test('data ilegível é vencida, não silêncio', () => {
  assert.equal(staleQuotes(linha('ontem'), Date.now()).length, 1);
});

test('vencida e sem issue aberta: cria o rótulo e abre a issue', async () => {
  const { impl, chamadas } = fakeFetch({
    [LISTA]: [200, []],
    [`POST ${BASE}/labels`]: [422, {}],
    [`POST ${BASE}/issues`]: [201, { number: 7 }],
  });
  const r = await reportIssue({ vencidas: ['BRL: x'], repo: REPO, token: 't', fetchImpl: impl });
  assert.equal(r, 'abriu #7');
  assert.deepEqual(chamadas.at(-1).body.labels, [ISSUE_LABEL]);
  assert.match(chamadas.at(-1).body.body, /- BRL: x/);
});

test('vencida com issue aberta: comenta, não duplica', async () => {
  const { impl, chamadas } = fakeFetch({
    [LISTA]: [200, [{ number: 3, pull_request: {} }, { number: 5 }]],
    [`POST ${BASE}/issues/5/comments`]: [201, {}],
  });
  const r = await reportIssue({ vencidas: ['BRL: x'], repo: REPO, token: 't', fetchImpl: impl });
  assert.equal(r, 'comentou #5');
  assert.equal(chamadas.length, 2);
});

test('em dia com issue aberta: comenta e fecha (controle)', async () => {
  const { impl } = fakeFetch({
    [LISTA]: [200, [{ number: 5 }]],
    [`POST ${BASE}/issues/5/comments`]: [201, {}],
    [`PATCH ${BASE}/issues/5`]: [200, {}],
  });
  assert.equal(
    await reportIssue({ vencidas: [], repo: REPO, token: 't', fetchImpl: impl }),
    'fechou #5',
  );
});

test('em dia e nada aberto: nenhuma escrita (controle)', async () => {
  const { impl, chamadas } = fakeFetch({ [LISTA]: [200, []] });
  assert.equal(
    await reportIssue({ vencidas: [], repo: REPO, token: 't', fetchImpl: impl }),
    'nada a fazer',
  );
  assert.equal(chamadas.length, 1);
});

test('erro da API sobe — o job tem de ficar vermelho', async () => {
  const { impl } = fakeFetch({
    [LISTA]: [200, []],
    [`POST ${BASE}/labels`]: [403, {}],
  });
  await assert.rejects(
    reportIssue({ vencidas: ['BRL: x'], repo: REPO, token: 't', fetchImpl: impl }),
    /POST \/labels: HTTP 403/,
  );
});

// --- Margem da tabela BRL (task #648) ---------------------------------------
// A banda do spec (fallback_band_pct, 10%) é simétrica: com a cotação entre
// 5,50 e ~5,00 a tabela BRL vende abaixo do custo e o gate fica verde. Margem =
// cotação / divisor - 1 (o cliente paga preço/divisor em crédito; o custo é
// preço/cotação).

test('lê o divisor e o piso de margem do fixture', () => {
  const fx = readFx(fs.readFileSync(FIXTURE, 'utf8'));
  assert.equal(fx.BRL.image_divisor, 5.5);
  assert.equal(fx.BRL.margin_floor_pct, 0.5);
  assert.equal(MARGEM_PISO_PADRAO_PCT, 0.5);
});

test('cotação 5,49 contra divisor 5,5: margem negativa é vermelho', () => {
  const { vermelhos, amarelos } = marginAlerts(cambio(5.49));
  assert.deepEqual(amarelos, []);
  assert.deepEqual(vermelhos, [
    'BRL: cotação 5.49 <= divisor da imagem 5.5 — a tabela BRL vende abaixo do custo (margem -0.18%)',
  ]);
});

// Pelo parser, no texto do yaml real: o divisor e o piso vêm DEPOIS de blocos
// `note:` multilinha, e um corte de moeda sem âncora os perdia em silêncio.
test('fixture: 5,49 vermelho, 5,52 amarelo, 5,5593 nada', () => {
  const real = fs.readFileSync(FIXTURE, 'utf8');
  const com = (cotacao) =>
    marginAlerts({ BRL: readFx(noBRL(real, /^( {6}per_usd:\s*)[0-9.]+/m, `$1${cotacao}`)).BRL });
  assert.equal(com(5.49).vermelhos.length, 1);
  assert.deepEqual(com(5.52).vermelhos, []);
  assert.equal(com(5.52).amarelos.length, 1);
  assert.deepEqual(com(5.5593), { vermelhos: [], amarelos: [] });
});

test('cotação igual ao divisor: margem zero também é vermelho', () => {
  assert.equal(marginAlerts(cambio(5.5)).vermelhos.length, 1);
});

// Decisão do dono de 01/12/2026: divisor 5,5 com margem ~1%, reavaliar se o
// câmbio cair mais. O piso de 0,5% chama o dono quando a margem cai ~metade.
test('cotação 5,5593 (decisão de 01/12, margem ~1,08%): nenhum aviso', () => {
  assert.deepEqual(marginAlerts(cambio(5.5593)), { vermelhos: [], amarelos: [] });
});

test('cotação 5,52 contra divisor 5,5 (margem 0,36%): amarelo, sem vermelho', () => {
  const { vermelhos, amarelos } = marginAlerts(cambio(5.52));
  assert.deepEqual(vermelhos, []);
  assert.deepEqual(amarelos, [
    'BRL: margem da tabela BRL de 0.36% (cotação 5.52, divisor 5.5), abaixo do piso de 0.5%',
  ]);
});

test('o piso vem do yaml, com padrão de 0,5% se faltar', () => {
  assert.equal(marginAlerts(cambio(5.5593, { margin_floor_pct: 2 })).amarelos.length, 1);
  assert.equal(marginAlerts(cambio(5.52)).amarelos.length, 1); // 0,36% < 0,5% padrão
  assert.deepEqual(marginAlerts(cambio(5.53)), { vermelhos: [], amarelos: [] }); // 0,55%
});

test('moeda sem image_divisor não tem margem a vigiar', () => {
  assert.deepEqual(marginAlerts({ EUR: { per_usd: 0.9 } }), { vermelhos: [], amarelos: [] });
});

test('divisor, cotação ou piso ilegível é vermelho, não silêncio', () => {
  assert.equal(marginAlerts(cambio(Number.NaN)).vermelhos.length, 1);
  assert.equal(marginAlerts(cambio(5.6, { image_divisor: Number.NaN })).vermelhos.length, 1);
  assert.equal(marginAlerts(cambio(5.6, { margin_floor_pct: Number.NaN })).vermelhos.length, 1);
});

test('margem negativa e sem issue aberta: abre a issue com rótulo próprio', async () => {
  const { impl, chamadas } = fakeFetch({
    [MARGEM_LISTA]: [200, []],
    [`POST ${BASE}/labels`]: [201, {}],
    [`POST ${BASE}/issues`]: [201, { number: 11 }],
  });
  const vermelhos = marginAlerts(cambio(5.49)).vermelhos;
  const r = await reportMarginIssue({ vermelhos, repo: REPO, token: 't', fetchImpl: impl });
  assert.equal(r, 'abriu #11');
  assert.equal(chamadas[1].body.name, MARGIN_ISSUE_LABEL);
  assert.notEqual(MARGIN_ISSUE_LABEL, ISSUE_LABEL);
  assert.deepEqual(chamadas.at(-1).body.labels, [MARGIN_ISSUE_LABEL]);
  assert.match(chamadas.at(-1).body.body, /vende abaixo do custo/);
});

test('margem de volta acima de zero com issue aberta: comenta e fecha', async () => {
  const { impl } = fakeFetch({
    [MARGEM_LISTA]: [200, [{ number: 11 }]],
    [`POST ${BASE}/issues/11/comments`]: [201, {}],
    [`PATCH ${BASE}/issues/11`]: [200, {}],
  });
  const vermelhos = marginAlerts(cambio(5.5593)).vermelhos;
  assert.equal(
    await reportMarginIssue({ vermelhos, repo: REPO, token: 't', fetchImpl: impl }),
    'fechou #11',
  );
});

test('margem baixa e sem issue aberta: abre a issue fx-margin-low', async () => {
  const { impl, chamadas } = fakeFetch({
    [MARGEM_BAIXA_LISTA]: [200, []],
    [`POST ${BASE}/labels`]: [201, {}],
    [`POST ${BASE}/issues`]: [201, { number: 12 }],
  });
  const amarelos = marginAlerts(cambio(5.52)).amarelos;
  const r = await reportLowMarginIssue({ amarelos, repo: REPO, token: 't', fetchImpl: impl });
  assert.equal(r, 'abriu #12');
  assert.equal(LOW_MARGIN_ISSUE_LABEL, 'fx-margin-low');
  assert.equal(chamadas[1].body.name, LOW_MARGIN_ISSUE_LABEL);
  assert.deepEqual(chamadas.at(-1).body.labels, [LOW_MARGIN_ISSUE_LABEL]);
  assert.match(chamadas.at(-1).body.body, /0\.36%/);
});

test('margem baixa com issue aberta: comenta, não duplica', async () => {
  const { impl, chamadas } = fakeFetch({
    [MARGEM_BAIXA_LISTA]: [200, [{ number: 12 }]],
    [`POST ${BASE}/issues/12/comments`]: [201, {}],
  });
  const amarelos = marginAlerts(cambio(5.52)).amarelos;
  assert.equal(
    await reportLowMarginIssue({ amarelos, repo: REPO, token: 't', fetchImpl: impl }),
    'comentou #12',
  );
  assert.equal(chamadas.length, 2);
});

test('margem de volta acima do piso: fecha a issue fx-margin-low', async () => {
  const { impl } = fakeFetch({
    [MARGEM_BAIXA_LISTA]: [200, [{ number: 12 }]],
    [`POST ${BASE}/issues/12/comments`]: [201, {}],
    [`PATCH ${BASE}/issues/12`]: [200, {}],
  });
  const amarelos = marginAlerts(cambio(5.5593)).amarelos;
  assert.equal(
    await reportLowMarginIssue({ amarelos, repo: REPO, token: 't', fetchImpl: impl }),
    'fechou #12',
  );
});

// O job: vermelho derruba (exit 1); amarelo abre issue e fica verde (exit 0).
test('exitCode: margem negativa derruba o job, margem baixa não', () => {
  assert.equal(exitCode({ vencidas: [], ...marginAlerts(cambio(5.49)) }), 1);
  assert.equal(exitCode({ vencidas: [], ...marginAlerts(cambio(5.52)) }), 0);
  assert.equal(exitCode({ vencidas: [], ...marginAlerts(cambio(5.5593)) }), 0);
  assert.equal(exitCode({ vencidas: ['BRL: x'], vermelhos: [], amarelos: [] }), 1);
});

// --- Leitura pelo js-yaml vendorizado (rodada 7 da #387) --------------------
// Seis rodadas de revisão acharam YAML válido que o leitor feito à mão lia com
// outro câmbio. Agora o valor é o do js-yaml, e o esquema de meta.fx é conferido
// à parte: o que não é número finito > 0, data 'AAAA-MM-DD' entre aspas,
// inteiro > 0 ou chave conhecida é RECUSADO (exit 2), não lido como ausente.
const FIXO = fs.readFileSync(FIXTURE, 'utf8');
const valor = (campo, v, texto = FIXO) =>
  noBRL(texto, new RegExp(`^( {6}${campo}:)[^\\n]*`, 'm'), `$1 ${v}`);
const antes = (campo, inserir, texto = FIXO) =>
  noBRL(texto, new RegExp(`^( {6}${campo}:)`, 'm'), `${inserir}$1`);
const a549 = valor('per_usd', '5.49');
const RECUSA = /^meta\.fx/;

// A cópia é exatamente a do tarball publicado no npm, não uma edição local.
// Origem: https://registry.npmjs.org/js-yaml/-/js-yaml-4.3.2.tgz, integrity
// sha512-SFNOvSJ+Dgf/9An904Yx+CgSlIPCkIpao4qo51lpee25TIRejdH3rhR4EZMGoNx3/TP3O+wzWuiTFl4sqbltzA==
// (a mesma do package-lock); hashes de package/dist/js-yaml.js e package/LICENSE.
const VENDOR = path.join(__dirname, 'vendor', 'js-yaml');
const VENDOR_SHA256 = {
  'js-yaml.js': 'd4370eaa1b657d25595f0b426de5372de8f001661415ceac8ba043c1c06de7d2',
  LICENSE: 'a07bc24468b9654ce76a547d47a2db282d07733b715db4c73a98bd63961f9550',
};
test('js-yaml vendorizado é o 4.3.2 do npm, byte a byte, com a licença MIT', () => {
  for (const [arquivo, sha] of Object.entries(VENDOR_SHA256)) {
    const bytes = fs.readFileSync(path.join(VENDOR, arquivo));
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), sha, arquivo);
  }
  assert.match(fs.readFileSync(path.join(VENDOR, 'LICENSE'), 'utf8'), /^\(The MIT License\)/);
  assert.match(fs.readFileSync(path.join(VENDOR, 'README.md'), 'utf8'), /js-yaml-4\.3\.2\.tgz/);
});

test('o cron continua sem instalar nada e só com issues: write', () => {
  const wf = fs.readFileSync(WORKFLOW, 'utf8');
  assert.doesNotMatch(wf, /npm (?:ci|install|i )|yarn|pnpm/);
  assert.match(wf, /permissions:\n {6}contents: read\n {6}issues: write\n {4}steps:/);
});

test('o fixture lê exatamente os campos que a regra usa (controle)', () => {
  assert.deepEqual(readFx(FIXO), {
    BRL: {
      per_usd: 5.5593,
      checked_at: '2026-12-01',
      staleness_days: 7,
      image_divisor: 5.5,
      margin_floor_pct: 0.5,
    },
  });
});

test('linhas vazias, comentários e CRLF não mudam o que é lido (controle)', () => {
  const t = antes('image_divisor', '\n    # nota\n\n', a549).replace(/\n/g, '\r\n');
  assert.deepEqual(readFx(t), readFx(a549));
  assert.equal(marginAlerts(readFx(t)).vermelhos.length, 1);
});

const comPiso = (piso, cotacao = 5.5593) =>
  marginAlerts({ BRL: readFx(valor('margin_floor_pct', piso, valor('per_usd', cotacao))).BRL });

const FORA_DA_FAIXA = /margin_floor_pct fora da faixa > 0 e < 100/;
const NAO_DECIMAL = /margin_floor_pct tem de ser decimal simples de até 8 casas/;
for (const [piso, motivo] of [
  ['0', FORA_DA_FAIXA],
  ['0.0', FORA_DA_FAIXA],
  ['-0.5', NAO_DECIMAL],
  ['.inf', NAO_DECIMAL],
  ['1e999', NAO_DECIMAL],
  ['.nan', NAO_DECIMAL],
  ['abc', NAO_DECIMAL],
  ["'0.5'", NAO_DECIMAL],
  ['true', NAO_DECIMAL],
  ['', NAO_DECIMAL],
]) {
  test(`piso ${JSON.stringify(piso)} no yaml é recusado, não silêncio nem amarelo eterno`, () => {
    assert.throws(() => comPiso(piso, 5.52), motivo);
  });
}

test('piso válido no yaml continua valendo (controle)', () => {
  assert.equal(comPiso('0.5', 5.52).amarelos.length, 1);
  assert.deepEqual(comPiso('0.5', 5.5593), { vermelhos: [], amarelos: [] });
});

// Fronteira decimal: 5,5275 / 5,5 - 1 é 0,5% exatos no decimal, mas o ponto
// flutuante dá 0,49999999999998934% e o amarelo disparava falso. Margem IGUAL
// ao piso não é "abaixo do piso".
test('margem exatamente no piso (5,5275 contra 5,5 = 0,5%) não é amarelo', () => {
  assert.ok((5.5275 / 5.5 - 1) * 100 < 0.5); // a armadilha existe
  assert.deepEqual(comPiso('0.5', 5.5275), { vermelhos: [], amarelos: [] });
  assert.deepEqual(marginAlerts(cambio(5.5275)), { vermelhos: [], amarelos: [] });
  assert.deepEqual(marginAlerts(cambio(5.025, { image_divisor: 5 })), {
    vermelhos: [],
    amarelos: [],
  });
});

test('um décimo de milésimo abaixo da fronteira é amarelo', () => {
  assert.equal(comPiso('0.5', 5.5274).amarelos.length, 1); // 0,4982%
  assert.equal(comPiso('0.5', 5.5276).amarelos.length, 0); // 0,5018%
});

for (const [campo, v] of [
  ['per_usd', '.inf'],
  ['per_usd', '1e999'],
  ['per_usd', '5.5593abc'],
  ['per_usd', "'5.5593'"],
  ['per_usd', '-5.5593'],
  ['per_usd', '0'],
  ['per_usd', ''],
  ['per_usd', '[5.5593]'],
  ['per_usd', '+5.49'],
  ['image_divisor', 'Infinity'],
  ['image_divisor', '.inf'],
  ['image_divisor', '5.5abc'],
  ['image_divisor', '0'],
  ['image_divisor', '"5.5"'],
  ['staleness_days', '7.5'],
  ['staleness_days', '-7'],
  ['staleness_days', "'7'"],
  ['staleness_days', '7d'],
  ['staleness_days', ''],
  ['checked_at', '2026-12-01'],
  ['checked_at', "'2026-02-30'"],
  ['checked_at', "'2026-12-01T00:00:00Z'"],
  ['checked_at', "'01/12/2026'"],
  ['checked_at', "'2026-12-01 # not a comment'"],
  ['checked_at', "'ontem'"],
]) {
  test(`${campo} ${JSON.stringify(v)} no yaml é recusado`, () => {
    assert.throws(() => readFx(valor(campo, v, a549)), new RegExp(`meta\\.fx\\.BRL: ${campo}`));
  });
}

for (const [campo, v, lido] of [
  ['per_usd', '6', 6],
  ['staleness_days', '7 # semanal', 7],
  ['checked_at', '"2026-11-16"', '2026-11-16'],
  ['checked_at', "'2026-11-16' # fixing do BCE", '2026-11-16'],
]) {
  test(`${campo} ${JSON.stringify(v)} é lido como ${lido} (controle)`, () => {
    assert.equal(readFx(valor(campo, v, a549)).BRL[campo], lido);
  });
}

// Cada recusa afirma o SEU motivo: um /meta\.fx/ genérico casava com qualquer
// mensagem, e um ramo do validador podia sumir sem nenhum teste vermelho
// (mutações do Fable e do GLM, r7 da #387).
const FX_BLOCO = /^ {2}fx:\n(?:(?: {4,}[^\n]*)?\n)*/m;
const RECUSADOS = {
  'yaml que não parseia (chave duplicada)': [
    (t) => antes('image_divisor', '      per_usd: 9\n', t),
    /o yaml não é lido pelo js-yaml: duplicated mapping key/,
  ],
  'tab na indentação': [
    (t) => t.replace(/^ {6}(image_divisor:)/m, '\t$1'),
    /o yaml não é lido pelo js-yaml/,
  ],
  'documento que não é mapa': [() => '- meta\n', /meta\.fx: o documento não é um mapa/],
  'meta que não é mapa': [() => 'meta: 5\n', /meta\.fx: o documento não tem o mapa meta/],
  'fx que não é mapa': [() => 'meta:\n  fx: 5\n', /meta\.fx: meta não tem o mapa fx/],
  'fx vazio': [(t) => t.replace(FX_BLOCO, '  fx: {}\n'), /meta\.fx: bloco sem nenhuma moeda/],
  'fx só com EUR (sem BRL)': [
    (t) =>
      t.replace(
        FX_BLOCO,
        "  fx:\n    EUR:\n      per_usd: 0.9\n      checked_at: '2026-12-01'\n      staleness_days: 7\n",
      ),
    /meta\.fx: sem a moeda BRL, cuja margem é vigiada/,
  ],
  'moeda fora da forma XXX ao lado do BRL': [
    (t) => t.replace(/^( {2}fx:\n)/m, '$1    brl:\n      per_usd: 1\n'),
    /meta\.fx\.brl: moeda fora da forma "XXX"/,
  ],
  'moeda que não é mapa': [
    (t) => t.replace(FX_BLOCO, '  fx:\n    BRL: 5\n'),
    /meta\.fx\.BRL: a moeda não é um mapa/,
  ],
  'chave vigiada escrita errado': [
    (t) => noBRL(t, /^( {6})image_divisor:/m, '$1image_divsor:'),
    /meta\.fx\.BRL: chave desconhecida "image_divsor"/,
  ],
  'chave desconhecida com valor de texto': [
    (t) => antes('image_divisor', "      x: 'a'\n", t),
    /meta\.fx\.BRL: chave desconhecida "x"/,
  ],
  'chave do protótipo (constructor)': [
    (t) => antes('image_divisor', "      constructor: 'a'\n", t),
    /meta\.fx\.BRL: chave desconhecida "constructor"/,
  ],
  'nota que não é texto': [
    (t) => noBRL(t, /^( {6}source:)[^\n]*/m, '$1 5'),
    /meta\.fx\.BRL: source tem de ser texto/,
  ],
  'BRL sem per_usd': [(t) => noBRL(t, /^ {6}per_usd:[^\n]*\n/m, ''), /meta\.fx\.BRL: sem per_usd/],
  'BRL sem checked_at': [
    (t) => noBRL(t, /^ {6}checked_at:[^\n]*\n/m, ''),
    /meta\.fx\.BRL: sem checked_at/,
  ],
  'BRL sem staleness_days': [
    (t) => noBRL(t, /^ {6}staleness_days:[^\n]*\n/m, ''),
    /meta\.fx\.BRL: sem staleness_days/,
  ],
  'BRL sem image_divisor': [
    (t) => noBRL(t, /^ {6}image_divisor:[^\n]*\n/m, ''),
    /meta\.fx\.BRL: sem image_divisor/,
  ],
  'BRL sem margin_floor_pct': [
    (t) => noBRL(t, /^ {6}margin_floor_pct:[^\n]*\n/m, ''),
    /meta\.fx\.BRL: sem margin_floor_pct/,
  ],
  "checked_at só com ano e mês ('2026-12')": [
    (t) => valor('checked_at', "'2026-12'", t),
    /meta\.fx\.BRL: checked_at tem de ser/,
  ],
  "checked_at só com o ano ('2026')": [
    (t) => valor('checked_at', "'2026'", t),
    /meta\.fx\.BRL: checked_at tem de ser/,
  ],
};

for (const [nome, [quebra, motivo]] of Object.entries(RECUSADOS)) {
  test(`${nome}: o leitor recusa pelo motivo certo`, () => {
    assert.notEqual(quebra(a549), a549, 'a variante não mudou o yaml');
    assert.throws(() => readFx(quebra(a549)), motivo);
  });
}

test('EUR sem image_divisor é opcional por contrato, e source/notas são texto (controle)', () => {
  const eur =
    "    EUR:\n      per_usd: 0.9\n      checked_at: '2026-12-01'\n      staleness_days: 7\n      source: bce\n      eur_note: x\n";
  const fx = readFx(FIXO.replace(/^( {2}fx:\n)/m, `$1${eur}`));
  assert.deepEqual(fx.EUR, { per_usd: 0.9, checked_at: '2026-12-01', staleness_days: 7 });
  assert.deepEqual(marginAlerts({ EUR: fx.EUR }), { vermelhos: [], amarelos: [] });
});

// --- Transições de issue pelo run(), com o yaml real e fetch falso -----------
// Sem relógio: `now` é o meio-dia do próprio checked_at lido.
const meioDia = (t) => Date.parse(`${readFx(t).BRL.checked_at}T12:00:00Z`);
const env = { GITHUB_TOKEN: 't', REPO: REPO };
const calado = { log() {}, warn() {}, error() {} };
const NOVO_DIA = Date.parse('2026-12-01T12:00:00Z');

test('margem negativa com issue aberta: comenta, NÃO fecha, exit 1', async () => {
  const { impl, chamadas } = fakeFetch({
    [ILEGIVEL_LISTA]: [200, []],
    [LISTA]: [200, []],
    [MARGEM_LISTA]: [200, [{ number: 11 }]],
    [`POST ${BASE}/issues/11/comments`]: [201, {}],
    [MARGEM_BAIXA_LISTA]: [200, []],
  });
  const codigo = await run({ texto: a549, now: meioDia(a549), env, fetchImpl: impl, log: calado });
  assert.equal(codigo, 1);
  assert.ok(!chamadas.some((c) => c.chave.startsWith('PATCH')));
  assert.match(chamadas.at(-2).body.body, /vende abaixo do custo/);
});

test('piso 2 a 5,5593: abre fx-margin-low, exit 0', async () => {
  const texto = valor('margin_floor_pct', '2');
  const { impl, chamadas } = fakeFetch({
    [ILEGIVEL_LISTA]: [200, []],
    [LISTA]: [200, []],
    [MARGEM_LISTA]: [200, []],
    [MARGEM_BAIXA_LISTA]: [200, []],
    [`POST ${BASE}/labels`]: [201, {}],
    [`POST ${BASE}/issues`]: [201, { number: 12 }],
  });
  const codigo = await run({ texto, now: meioDia(texto), env, fetchImpl: impl, log: calado });
  assert.equal(codigo, 0);
  assert.deepEqual(chamadas.at(-1).body.labels, [LOW_MARGIN_ISSUE_LABEL]);
});

test('margem recuperada de verdade: fecha a issue negativa (controle)', async () => {
  const { impl } = fakeFetch({
    [ILEGIVEL_LISTA]: [200, []],
    [LISTA]: [200, []],
    [MARGEM_LISTA]: [200, [{ number: 11 }]],
    [`POST ${BASE}/issues/11/comments`]: [201, {}],
    [`PATCH ${BASE}/issues/11`]: [200, {}],
    [MARGEM_BAIXA_LISTA]: [200, []],
  });
  assert.equal(
    await run({ texto: FIXO, now: meioDia(FIXO), env, fetchImpl: impl, log: calado }),
    0,
  );
});

// --- Sensor ilegível (Fable r6, item 8) --------------------------------------
// A recusa derruba o job (exit 2) e, com token, abre ou comenta uma issue
// própria: o vermelho genérico do Actions não pode ser o único sinal enquanto o
// alarme de margem está mudo. As issues de idade e de margem NÃO são tocadas.
const [quebra, MOTIVO_QUEBRADO] = RECUSADOS['chave vigiada escrita errado'];
const quebrado = quebra(a549);

test('recusa sem token: rejeita sem nenhuma chamada à API', async () => {
  const { impl, chamadas } = fakeFetch({});
  await assert.rejects(
    run({ texto: quebrado, now: 0, env: {}, fetchImpl: impl, log: calado }),
    MOTIVO_QUEBRADO,
  );
  assert.equal(chamadas.length, 0);
});

test('recusa com token: abre a issue de sensor ilegível e não toca nas outras', async () => {
  const { impl, chamadas } = fakeFetch({
    [ILEGIVEL_LISTA]: [200, []],
    [`POST ${BASE}/labels`]: [201, {}],
    [`POST ${BASE}/issues`]: [201, { number: 13 }],
  });
  await assert.rejects(
    run({ texto: quebrado, now: 0, env, fetchImpl: impl, log: calado }),
    MOTIVO_QUEBRADO,
  );
  assert.deepEqual(
    chamadas.map((c) => c.chave),
    [ILEGIVEL_LISTA, `POST ${BASE}/labels`, `POST ${BASE}/issues`],
  );
  assert.equal(chamadas[1].body.name, UNREADABLE_ISSUE_LABEL);
  assert.deepEqual(chamadas[2].body.labels, [UNREADABLE_ISSUE_LABEL]);
  assert.match(chamadas[2].body.body, /image_divsor/);
  assert.match(chamadas[2].body.body, /NÃO foram conferidas/);
  assert.ok(
    ![ISSUE_LABEL, MARGIN_ISSUE_LABEL, LOW_MARGIN_ISSUE_LABEL].includes(UNREADABLE_ISSUE_LABEL),
  );
});

test('recusa com a issue de sensor ilegível aberta: comenta, não duplica', async () => {
  const { impl, chamadas } = fakeFetch({
    [ILEGIVEL_LISTA]: [200, [{ number: 13 }]],
    [`POST ${BASE}/issues/13/comments`]: [201, {}],
  });
  await assert.rejects(
    run({ texto: quebrado, now: 0, env, fetchImpl: impl, log: calado }),
    MOTIVO_QUEBRADO,
  );
  assert.equal(chamadas.length, 2);
});

test('leitura boa fecha a issue de sensor ilegível aberta (controle)', async () => {
  const { impl, chamadas } = fakeFetch({
    [ILEGIVEL_LISTA]: [200, [{ number: 13 }]],
    [`POST ${BASE}/issues/13/comments`]: [201, {}],
    [`PATCH ${BASE}/issues/13`]: [200, {}],
    [LISTA]: [200, []],
    [MARGEM_LISTA]: [200, []],
    [MARGEM_BAIXA_LISTA]: [200, []],
  });
  assert.equal(
    await run({ texto: FIXO, now: meioDia(FIXO), env, fetchImpl: impl, log: calado }),
    0,
  );
  assert.deepEqual(
    chamadas.filter((c) => c.chave.startsWith('PATCH')).map((c) => c.chave),
    [`PATCH ${BASE}/issues/13`],
  );
  assert.equal(
    await reportUnreadable({
      falhas: [],
      repo: REPO,
      token: 't',
      fetchImpl: fakeFetch({ [ILEGIVEL_LISTA]: [200, []] }).impl,
    }),
    'nada a fazer',
  );
});

// --- Reproduções de Astra e Fable (rodadas 5 e 6) -----------------------------
// Cada uma fez o leitor à mão ler outro câmbio e FECHAR a issue da margem. Com
// todas as issues abertas, o run() pode recusar ou alarmar, nunca fechar a da
// margem que o caso tem de manter aberta.
const ABERTAS = {
  [ISSUE_LABEL]: 21,
  [MARGIN_ISSUE_LABEL]: 22,
  [LOW_MARGIN_ISSUE_LABEL]: 23,
  [UNREADABLE_ISSUE_LABEL]: 24,
};
function todasAbertas() {
  const chamadas = [];
  const impl = async (url, { method, body }) => {
    chamadas.push({ chave: `${method} ${url}`, body: body ? JSON.parse(body) : undefined });
    const rotulo = /labels=([\w-]+)/.exec(url);
    if (method === 'GET' && rotulo)
      return { ok: true, status: 200, json: async () => [{ number: ABERTAS[rotulo[1]] }] };
    if (method === 'GET') throw new Error(`rota não prevista: ${method} ${url}`);
    return { ok: true, status: 201, json: async () => ({}) };
  };
  return { impl, chamadas };
}

const { casos } = casosAdversarios(FIXO);
for (const caso of casos) {
  test(`${caso.nome}: recusa ou alarma, nunca fecha fx-margin-${caso.tipo === 'negativa' ? 'negative' : 'low'}`, async () => {
    const issue = caso.tipo === 'negativa' ? 22 : 23;
    const { impl, chamadas } = todasAbertas();
    let codigo;
    try {
      codigo = await run({ texto: caso.texto, now: NOVO_DIA, env, fetchImpl: impl, log: calado });
    } catch (erro) {
      assert.match(erro.message, RECUSA);
      // A recusa não fecha nada, nem a fx-sensor-unreadable (Fable, r9 da #387).
      assert.ok(!chamadas.some((c) => c.chave.startsWith('PATCH')), 'fechou uma issue');
      assert.ok(
        chamadas.every(
          (c) => c.chave.includes(UNREADABLE_ISSUE_LABEL) || c.chave.includes('/issues/24'),
        ),
      );
      assert.ok(chamadas.some((c) => c.chave === `POST ${BASE}/issues/24/comments`));
      return;
    }
    assert.ok(!chamadas.some((c) => c.chave === `PATCH ${BASE}/issues/${issue}`), 'fechou a issue');
    assert.ok(chamadas.some((c) => c.chave === `POST ${BASE}/issues/${issue}/comments`));
    assert.equal(codigo, caso.tipo === 'negativa' ? 1 : 0);
  });
}

// Cada caso chega ao ponto que anuncia: o js-yaml lê o documento (ou o recusa de
// propósito), e só então o sensor recusa ou lê o MESMO valor. A isca com aspas
// sem dobrar fazia três casos morrerem no parser antes da âncora, da tag e do
// `?` (Fable, r7 da #387).
const CAMPOS = ['per_usd', 'checked_at', 'staleness_days', 'image_divisor', 'margin_floor_pct'];
for (const caso of casos) {
  test(`${caso.nome}: o js-yaml ${caso.yaml === 'le' ? 'lê o documento' : 'recusa'} e o sensor recusa ou lê o mesmo`, () => {
    let doc;
    try {
      doc = yaml.load(caso.texto);
    } catch {
      assert.equal(caso.yaml, 'recusa', 'o js-yaml recusou um caso que devia chegar ao sensor');
      assert.throws(() => readFx(caso.texto), /o yaml não é lido pelo js-yaml/);
      return;
    }
    assert.equal(caso.yaml, 'le', 'o js-yaml leu um caso declarado como YAML inválido');
    let lido;
    try {
      lido = readFx(caso.texto);
    } catch (erro) {
      assert.match(erro.message, RECUSA);
      return;
    }
    const bruto = doc.meta.fx;
    for (const moeda of Object.keys(lido)) {
      for (const campo of CAMPOS) {
        assert.equal(lido[moeda][campo], bruto[moeda][campo], `${moeda}.${campo}`);
      }
    }
  });
}

test('há casos lidos que alarmam fx-margin-low, não só recusas (controle)', () => {
  const baixas = casos.filter((c) => c.tipo === 'baixa');
  const lidas = baixas.filter((c) => {
    try {
      return marginAlerts(readFx(c.texto)).amarelos.length === 1;
    } catch {
      return false;
    }
  });
  assert.ok(lidas.length >= 1, 'nenhum caso "baixa" é lido');
});

// --- Fronteiras exatas da margem (Astra, r7 da #387) -------------------------
// A decisão compara frações decimais exatas: 5.52749999 contra 5.5 é 0,4999998%,
// abaixo do piso de 0,5%, e não pode fechar fx-margin-low; 5.5275 é 0,5% exato e
// fecha. O veredito esperado de cada caso foi calculado à mão, não pela marginAlerts.
for (const f of fronteiras(FIXO)) {
  test(`fronteira ${f.nome}: margem ${f.margem}, margem baixa ${f.margemBaixa}`, async () => {
    const { impl, chamadas } = todasAbertas();
    const codigo = await run({ texto: f.texto, now: NOVO_DIA, env, fetchImpl: impl, log: calado });
    const acao = (n) =>
      chamadas.some((c) => c.chave === `PATCH ${BASE}/issues/${n}`) ? 'fecha' : 'alarma';
    assert.equal(acao(22), f.margem, 'fx-margin-negative');
    assert.equal(acao(23), f.margemBaixa, 'fx-margin-low');
    assert.equal(codigo, f.margem === 'alarma' ? 1 : 0);
  });
}

test('números que o JS escreve com expoente entram na conta exata pelo valor', () => {
  // String(1e-7) é '1e-7': sem o expoente o piso viraria 1% e daria amarelo.
  assert.deepEqual(marginAlerts(cambio(5.5000001, { margin_floor_pct: 1e-7 })), {
    vermelhos: [],
    amarelos: [],
  });
  assert.equal(marginAlerts(cambio(5.5000001, { margin_floor_pct: 1e-5 })).amarelos.length, 1);
  // No yaml o piso vem em decimal simples; o número que ele dá ainda se escreve
  // com expoente no JS.
  assert.equal(readFx(valor('margin_floor_pct', '0.0000001', FIXO)).BRL.margin_floor_pct, 1e-7);
  assert.deepEqual(marginAlerts(cambio(1e21, { image_divisor: 1e20 })), {
    vermelhos: [],
    amarelos: [],
  });
});

// --- Data no futuro (Astra, r5 da #387) ----------------------------------------
test('checked_at depois de hoje não é cotação em dia', () => {
  const hoje = Date.parse('2026-12-01T12:00:00Z');
  assert.deepEqual(staleQuotes(linha('2026-12-01'), hoje), []);
  assert.deepEqual(staleQuotes(linha('2026-12-02'), hoje), [
    'BRL: checked_at 2026-12-02 no futuro — o sensor não sabe a idade',
  ]);
  assert.equal(staleQuotes(linha('2099-01-01'), hoje).length, 1);
});

// --- O processo de verdade (Fable, r7 da #387) -------------------------------
// run() rejeitar não basta: é o main() que transforma a recusa em exit 2. Roda o
// script numa cópia, sem token e sem rede, com a data de hoje no fixture para a
// idade não depender do dia em que a prova roda.
function processo(texto) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-quote-age-'));
  try {
    fs.mkdirSync(path.join(dir, 'pricing'));
    fs.cpSync(path.join(__dirname, 'vendor'), path.join(dir, 'scripts', 'vendor'), {
      recursive: true,
    });
    fs.copyFileSync(
      path.join(__dirname, 'fx-quote-age.cjs'),
      path.join(dir, 'scripts', 'fx-quote-age.cjs'),
    );
    fs.writeFileSync(path.join(dir, 'pricing', 'provider-costs.yaml'), texto);
    return spawnSync(process.execPath, [path.join(dir, 'scripts', 'fx-quote-age.cjs')], {
      env: { PATH: process.env.PATH },
      encoding: 'utf8',
      timeout: 30000,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const hoje = new Date().toISOString().slice(0, 10);
const deHoje = (t) => valor('checked_at', `'${hoje}'`, t);

test('o processo sai 2 na recusa, 1 na margem negativa e 0 no fixture saudável', () => {
  const recusa = processo(deHoje(quebrado));
  assert.equal(recusa.status, 2, recusa.stderr);
  assert.match(recusa.stderr, /fx-quote-age: meta\.fx\.BRL: chave desconhecida "image_divsor"/);
  assert.equal(processo(deHoje(a549)).status, 1);
  const saudavel = processo(deHoje(FIXO));
  assert.equal(saudavel.status, 0, saudavel.stderr);
});

// --- Domínio dos números da margem (Astra e Fable, r8 da #387) ---------------
// Fora de decimal simples com até 8 casas e da faixa de cada campo, a conta
// exata não vale: o double de 1000000000000000256 escreve-se ...300, um piso de
// 2.8e-14 some, e 5.52749999999999999 vira o double de 5.5275. O sensor recusa,
// com o motivo, em vez de decidir sobre o número errado.
const DECIMAL = (campo) =>
  new RegExp(`meta\\.fx\\.BRL: ${campo} tem de ser decimal simples de até 8 casas`);
const FAIXA = (campo) => new RegExp(`meta\\.fx\\.BRL: ${campo} fora da faixa`);
for (const [nome, campo, v, motivo] of [
  ['Astra 1: cotação inteira gigante', 'per_usd', '1000000000000000256', FAIXA('per_usd')],
  [
    'Astra 1: divisor 1e18 por extenso',
    'image_divisor',
    '1000000000000000000',
    FAIXA('image_divisor'),
  ],
  ['Astra 1: piso 2.8e-14', 'margin_floor_pct', '2.8e-14', DECIMAL('margin_floor_pct')],
  ['Astra 2: piso 1.1e-14', 'margin_floor_pct', '1.1e-14', DECIMAL('margin_floor_pct')],
  ['Fable 6: cotação com 17 casas', 'per_usd', '5.52749999999999999', DECIMAL('per_usd')],
  [
    'Fable 6: piso com 17 casas',
    'margin_floor_pct',
    '0.50000000000000001',
    DECIMAL('margin_floor_pct'),
  ],
  ['9 casas', 'per_usd', '5.527499999', DECIMAL('per_usd')],
  ['expoente', 'per_usd', '5.5275e0', DECIMAL('per_usd')],
  ['hexadecimal', 'per_usd', '0x5', DECIMAL('per_usd')],
  ['sublinhado', 'per_usd', '5_5', DECIMAL('per_usd')],
  ['zero à esquerda', 'image_divisor', '05.5', DECIMAL('image_divisor')],
  ['sem parte inteira', 'image_divisor', '.5', DECIMAL('image_divisor')],
  ['float explícito', 'per_usd', '!!float "5.5e0"', DECIMAL('per_usd')],
  ['per_usd logo abaixo de 0.01', 'per_usd', '0.00999999', FAIXA('per_usd')],
  ['per_usd logo acima de 100000', 'per_usd', '100000.00000001', FAIXA('per_usd')],
  ['divisor logo abaixo de 0.5', 'image_divisor', '0.49999999', FAIXA('image_divisor')],
  ['divisor logo acima de 50', 'image_divisor', '50.00000001', FAIXA('image_divisor')],
  ['piso 100', 'margin_floor_pct', '100', FAIXA('margin_floor_pct')],
]) {
  test(`domínio: ${nome} (${campo}: ${v}) é recusado pelo motivo`, () => {
    assert.throws(() => readFx(valor(campo, v, FIXO)), motivo);
  });
}

for (const [campo, v, numero] of [
  ['per_usd', '0.01', 0.01],
  ['per_usd', '100000', 100000],
  ['per_usd', '5.52749999', 5.52749999],
  ['image_divisor', '0.5', 0.5],
  ['image_divisor', '50', 50],
  ['margin_floor_pct', '0.00000001', 1e-8],
  ['margin_floor_pct', '99.99999999', 99.99999999],
  ['per_usd', '!!float "5.5"', 5.5],
]) {
  test(`domínio: ${campo} ${v} na fronteira é lido (controle)`, () => {
    assert.equal(readFx(valor(campo, v, FIXO)).BRL[campo], numero);
  });
}

// A prova do domínio é o readFx, que confere o TEXTO do yaml. Conferir
// String(n) aqui recusava um piso válido: 0.00000001 escreve-se 1e-8 no JS e o
// selftest ficava vermelho em todo PR (Astra, r9 da #387).
test('o arquivo real e o fixture estão dentro do domínio', () => {
  const textos = {
    [TABELA]: fs.readFileSync(TABELA, 'utf8'),
    [FIXTURE]: FIXO,
    'fixture com o piso mínimo': valor('margin_floor_pct', '0.00000001', FIXO),
    'fixture com o piso 0.0000001': valor('margin_floor_pct', '0.0000001', FIXO),
  };
  for (const [nome, texto] of Object.entries(textos)) {
    const { BRL } = readFx(texto);
    for (const campo of Object.keys(DOMINIO_FX)) assert.ok(campo in BRL, `${nome}: ${campo}`);
  }
  assert.equal(readFx(textos['fixture com o piso mínimo']).BRL.margin_floor_pct, 1e-8);
  assert.equal(CASAS_FX, 8);
});

test('Astra 1 pelo run(): recusa e não fecha fx-margin-low', async () => {
  const astra = valor(
    'margin_floor_pct',
    '2.8e-14',
    valor('image_divisor', '1000000000000000000', valor('per_usd', '1000000000000000256', FIXO)),
  );
  const { impl, chamadas } = todasAbertas();
  await assert.rejects(
    run({ texto: astra, now: NOVO_DIA, env, fetchImpl: impl, log: calado }),
    FAIXA('per_usd'),
  );
  assert.ok(!chamadas.some((c) => c.chave.startsWith('PATCH')), 'fechou alguma issue');
  assert.ok(chamadas.some((c) => c.chave === `POST ${BASE}/issues/24/comments`));
});

test('o processo sai 2 na cotação fora do domínio', () => {
  const r = processo(deHoje(valor('per_usd', '5.52749999999999999', FIXO)));
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, DECIMAL('per_usd'));
});
