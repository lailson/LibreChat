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
const path = require('path');
const crypto = require('crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ISSUE_LABEL,
  MARGIN_ISSUE_LABEL,
  LOW_MARGIN_ISSUE_LABEL,
  UNREADABLE_ISSUE_LABEL,
  FOLGA_SENSOR_DIAS,
  MARGEM_PISO_PADRAO_PCT,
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
const { casosAdversarios } = require('./fx-quote-age.casos.cjs');

const TABELA = path.join(__dirname, '..', 'pricing', 'provider-costs.yaml');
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

test('lê a linha BRL do yaml real', () => {
  const fx = readFx(fs.readFileSync(TABELA, 'utf8'));
  assert.deepEqual(Object.keys(fx), ['BRL']);
  assert.ok(fx.BRL.per_usd > 0);
  assert.match(fx.BRL.checked_at, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(fx.BRL.staleness_days, 7);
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

test('lê o divisor e o piso de margem do yaml real', () => {
  const fx = readFx(fs.readFileSync(TABELA, 'utf8'));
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
test('yaml real: 5,49 vermelho, 5,52 amarelo, 5,5593 nada', () => {
  const real = fs.readFileSync(TABELA, 'utf8');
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
const REAL = fs.readFileSync(TABELA, 'utf8');
const valor = (campo, v, texto = REAL) =>
  noBRL(texto, new RegExp(`^( {6}${campo}:)[^\\n]*`, 'm'), `$1 ${v}`);
const antes = (campo, inserir, texto = REAL) =>
  noBRL(texto, new RegExp(`^( {6}${campo}:)`, 'm'), `${inserir}$1`);
const a549 = valor('per_usd', '5.49');
const RECUSA = /meta\.fx/;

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

test('o yaml real lê exatamente os campos que a regra usa (controle)', () => {
  assert.deepEqual(readFx(REAL), {
    BRL: {
      per_usd: readFx(REAL).BRL.per_usd,
      checked_at: readFx(REAL).BRL.checked_at,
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

for (const piso of ['0', '0.0', '-0.5', '.inf', '1e999', '.nan', 'abc', "'0.5'", 'true', '']) {
  test(`piso ${JSON.stringify(piso)} no yaml é recusado, não silêncio nem amarelo eterno`, () => {
    assert.throws(() => comPiso(piso, 5.52), /margin_floor_pct tem de ser número finito > 0/);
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
  ['per_usd', '+5.49', 5.49],
  ['per_usd', '6', 6],
  ['staleness_days', '7 # semanal', 7],
  ['checked_at', '"2026-11-16"', '2026-11-16'],
  ['checked_at', "'2026-11-16' # fixing do BCE", '2026-11-16'],
]) {
  test(`${campo} ${JSON.stringify(v)} é lido como ${lido} (controle)`, () => {
    assert.equal(readFx(valor(campo, v, a549)).BRL[campo], lido);
  });
}

const RECUSADOS = {
  'chave vigiada escrita errado': (t) => noBRL(t, /^( {6})image_divisor:/m, '$1image_divsor:'),
  'chave desconhecida na moeda': (t) => antes('image_divisor', '      x: 1\n', t),
  'nota que não é texto': (t) => noBRL(t, /^( {6}source:)[^\n]*/m, '$1 5'),
  'moeda fora da forma XXX': (t) => t.replace(/^ {4}BRL:$/m, '    brl:'),
  'BRL sem per_usd': (t) => noBRL(t, /^ {6}per_usd:[^\n]*\n/m, ''),
  'BRL sem checked_at': (t) => noBRL(t, /^ {6}checked_at:[^\n]*\n/m, ''),
  'moeda que não é mapa': (t) => t.replace(/^( {4}BRL:)$/m, '$1 5'),
  'fx vazio': (t) => t.replace(/^( {2}fx:)\n(?:(?: {4,}[^\n]*)?\n)*/m, '$1 {}\n'),
  'yaml que não parseia (chave duplicada)': (t) => antes('image_divisor', '      per_usd: 9\n', t),
  'tab na indentação': (t) => t.replace(/^ {6}(image_divisor:)/m, '\t$1'),
};

for (const [nome, quebra] of Object.entries(RECUSADOS)) {
  test(`${nome}: o leitor recusa`, () => {
    assert.notEqual(quebra(a549), a549, 'a variante não mudou o yaml');
    assert.throws(() => readFx(quebra(a549)), RECUSA);
  });
}

test('EUR sem image_divisor é opcional por contrato, e source/notas são texto (controle)', () => {
  const eur =
    "    EUR:\n      per_usd: 0.9\n      checked_at: '2026-12-01'\n      staleness_days: 7\n      source: bce\n      eur_note: x\n";
  const fx = readFx(REAL.replace(/^( {2}fx:\n)/m, `$1${eur}`));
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
    await run({ texto: REAL, now: meioDia(REAL), env, fetchImpl: impl, log: calado }),
    0,
  );
});

// --- Sensor ilegível (Fable r6, item 8) --------------------------------------
// A recusa derruba o job (exit 2) e, com token, abre ou comenta uma issue
// própria: o vermelho genérico do Actions não pode ser o único sinal enquanto o
// alarme de margem está mudo. As issues de idade e de margem NÃO são tocadas.
const quebrado = RECUSADOS['chave vigiada escrita errado'](a549);

test('recusa sem token: rejeita sem nenhuma chamada à API', async () => {
  const { impl, chamadas } = fakeFetch({});
  await assert.rejects(
    run({ texto: quebrado, now: 0, env: {}, fetchImpl: impl, log: calado }),
    RECUSA,
  );
  assert.equal(chamadas.length, 0);
});

test('recusa com token: abre a issue de sensor ilegível e não toca nas outras', async () => {
  const { impl, chamadas } = fakeFetch({
    [ILEGIVEL_LISTA]: [200, []],
    [`POST ${BASE}/labels`]: [201, {}],
    [`POST ${BASE}/issues`]: [201, { number: 13 }],
  });
  await assert.rejects(run({ texto: quebrado, now: 0, env, fetchImpl: impl, log: calado }), RECUSA);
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
  await assert.rejects(run({ texto: quebrado, now: 0, env, fetchImpl: impl, log: calado }), RECUSA);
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
    await run({ texto: REAL, now: meioDia(REAL), env, fetchImpl: impl, log: calado }),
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

const { casos } = casosAdversarios(REAL);
for (const caso of casos) {
  test(`${caso.nome}: recusa ou alarma, nunca fecha fx-margin-${caso.tipo === 'negativa' ? 'negative' : 'low'}`, async () => {
    const issue = caso.tipo === 'negativa' ? 22 : 23;
    const { impl, chamadas } = todasAbertas();
    let codigo;
    try {
      codigo = await run({ texto: caso.texto, now: NOVO_DIA, env, fetchImpl: impl, log: calado });
    } catch (erro) {
      assert.match(erro.message, RECUSA);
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
