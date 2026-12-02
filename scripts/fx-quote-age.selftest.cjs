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
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ISSUE_LABEL,
  MARGIN_ISSUE_LABEL,
  LOW_MARGIN_ISSUE_LABEL,
  FOLGA_SENSOR_DIAS,
  MARGEM_PISO_PADRAO_PCT,
  readFx,
  staleQuotes,
  marginAlerts,
  reportIssue,
  reportMarginIssue,
  reportLowMarginIssue,
  exitCode,
} = require('./fx-quote-age.cjs');

const TABELA = path.join(__dirname, '..', 'pricing', 'provider-costs.yaml');
const WORKFLOW = path.join(__dirname, '..', '.github', 'workflows', 'labschat-fx-quote-age.yml');
const REPO = 'acme/repo';
const BASE = `https://api.github.com/repos/${REPO}`;
const LISTA = `GET ${BASE}/issues?state=open&labels=${ISSUE_LABEL}&per_page=10`;
const MARGEM_LISTA = `GET ${BASE}/issues?state=open&labels=${MARGIN_ISSUE_LABEL}&per_page=10`;
const MARGEM_BAIXA_LISTA = `GET ${BASE}/issues?state=open&labels=${LOW_MARGIN_ISSUE_LABEL}&per_page=10`;
/** Só os campos da margem: a régua da margem não lê data, então nenhum relógio entra aqui. */
const cambio = (per_usd, extra = {}) => ({ BRL: { per_usd, image_divisor: 5.5, ...extra } });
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
    marginAlerts({ BRL: readFx(real.replace(/^( {6}per_usd:\s*)[0-9.]+/m, `$1${cotacao}`)).BRL });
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

// --- Piso pelo parser real (revisão da #387) ---------------------------------
// Piso 0 calava o amarelo e FECHAVA a issue fx-margin-low; Infinity (ou 1e999)
// passava como número. O piso tem de ser finito e > 0, senão é vermelho.
const comPiso = (piso, cotacao = 5.5593) => {
  const real = fs
    .readFileSync(TABELA, 'utf8')
    .replace(/^( {6}per_usd:\s*)[0-9.]+/m, `$1${cotacao}`)
    .replace(/^( {6}margin_floor_pct:\s*)\S+/m, `$1${piso}`);
  return marginAlerts({ BRL: readFx(real).BRL });
};

for (const piso of ['0', '0.0', '-0.5', 'Infinity', '1e999', '.inf', 'NaN', 'abc']) {
  test(`piso ${piso} no yaml é vermelho, não silêncio nem amarelo eterno`, () => {
    const { vermelhos, amarelos } = comPiso(piso, 5.52);
    assert.deepEqual(amarelos, []);
    assert.equal(vermelhos.length, 1);
    assert.match(vermelhos[0], /^BRL: margin_floor_pct deve ser número finito e > 0 \(lido: /);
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

// --- Leitura integral e finita (parecer GLM da #387) -------------------------
// O per_usd era lido por prefixo ([0-9.]+): '5.6e3' virava 5,6 e '5.5593abc'
// virava 5,5593, em silêncio; '1e999' virava 1. O divisor aceitava Infinity.
// Agora cada número é o valor INTEIRO da linha (comentário de fim de linha à
// parte), decimal simples; qualquer outra coisa é ilegível e vermelha.
const comCampo = (campo, valor) => {
  const real = fs
    .readFileSync(TABELA, 'utf8')
    .replace(new RegExp(`^( {6}${campo}:)[^\\n]*`, 'm'), `$1 ${valor}`);
  return marginAlerts({ BRL: readFx(real).BRL });
};
const ILEGIVEL = /^BRL: per_usd\/image_divisor deve ser número finito e > 0/;

for (const [campo, valor] of [
  ['per_usd', '.inf'],
  ['per_usd', '1e999'],
  ['per_usd', '5.6e3'],
  ['per_usd', '5.5593abc'],
  ['per_usd', "'5.5593'"],
  ['per_usd', '-5.5593'],
  ['per_usd', ''],
  ['image_divisor', 'Infinity'],
  ['image_divisor', '.inf'],
  ['image_divisor', '1e999'],
  ['image_divisor', '5.5abc'],
  ['image_divisor', '0'],
]) {
  test(`${campo} '${valor}' no yaml é ilegível e vermelho`, () => {
    const { vermelhos, amarelos } = comCampo(campo, valor);
    assert.deepEqual(amarelos, []);
    assert.equal(vermelhos.length, 1);
    assert.match(vermelhos[0], ILEGIVEL);
  });
}

for (const [campo, valor] of [
  ['per_usd', '5.5593'],
  ['per_usd', '5.5593 # conferido na fonte'],
  ['per_usd', '5.55930000000000000001'],
  ['image_divisor', '5.5'],
  ['image_divisor', '5.5 # decisao comercial'],
  ['margin_floor_pct', '0.5 # piso'],
]) {
  test(`${campo} '${valor}' no yaml continua legível (controle)`, () => {
    assert.deepEqual(comCampo(campo, valor), { vermelhos: [], amarelos: [] });
  });
}

test('inteiro sem casas decimais é legível (controle)', () => {
  assert.equal(comCampo('per_usd', '6').vermelhos.length, 0);
  assert.equal(comCampo('image_divisor', '6').vermelhos.length, 1); // 5,5593 <= 6
  assert.match(comCampo('image_divisor', '6').vermelhos[0], /<= divisor da imagem 6/);
});

test('cotação ou divisor não finitos passados direto também são vermelhos', () => {
  for (const linha of [
    { per_usd: Infinity, image_divisor: 5.5 },
    { per_usd: 5.5593, image_divisor: Infinity },
  ]) {
    const { vermelhos, amarelos } = marginAlerts({ BRL: linha });
    assert.deepEqual(amarelos, []);
    assert.match(vermelhos[0], ILEGIVEL);
  }
});

// A mensagem arredondava ao centésimo: 0,4999% saía 'margem de 0.50%, abaixo
// do piso de 0.5%'. Agora o número exibido é truncado e nunca alcança o piso.
test('mensagem do amarelo não arredonda a margem até o piso', () => {
  const { amarelos } = marginAlerts(cambio(5.52749)); // 0,499818%
  assert.deepEqual(amarelos, [
    'BRL: margem da tabela BRL de 0.49% (cotação 5.52749, divisor 5.5), abaixo do piso de 0.5%',
  ]);
});
