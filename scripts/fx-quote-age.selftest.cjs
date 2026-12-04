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
  run,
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

// --- Piso pelo parser real (revisão da #387) ---------------------------------
// Piso 0 calava o amarelo e FECHAVA a issue fx-margin-low; Infinity (ou 1e999)
// passava como número. O piso tem de ser finito e > 0, senão é vermelho.
const comPiso = (piso, cotacao = 5.5593) => {
  const real = noBRL(
    noBRL(fs.readFileSync(TABELA, 'utf8'), /^( {6}per_usd:\s*)[0-9.]+/m, `$1${cotacao}`),
    /^( {6}margin_floor_pct:\s*)\S+/m,
    `$1${piso}`,
  );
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
  const real = noBRL(
    fs.readFileSync(TABELA, 'utf8'),
    new RegExp(`^( {6}${campo}:)[^\\n]*`, 'm'),
    `$1 ${valor}`,
  );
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

// --- Estrutura do bloco meta.fx (Astra, P1 na #387) --------------------------
// O bloco era recortado por regex que exigia linhas de 6 espaços em sequência:
// uma linha vazia ou um comentário antes de image_divisor encerrava a moeda ali,
// o divisor e o piso sumiam e o sensor calava (e fecharia a issue aberta). Os
// separadores e comentários de YAML não podem perder campo; forma inesperada
// tem de derrubar o sensor, não virar "campo ausente".
const REAL = fs.readFileSync(TABELA, 'utf8');
const antes = (campo, inserir, texto = REAL) =>
  noBRL(texto, new RegExp(`^( {6}${campo}:)`, 'm'), `${inserir}$1`);
const valor = (campo, v, texto = REAL) =>
  noBRL(texto, new RegExp(`^( {6}${campo}:)[^\\n]*`, 'm'), `$1 ${v}`);
const a549 = valor('per_usd', '5.49');
/** O bloco `  fx:` inteiro, até a próxima chave de `meta`. */
const FX_BLOCO = /^ {2}fx:\n(?:(?: {4,}[^\n]*)?\n)*/m;

const SEPARADORES = {
  'linha vazia': '\n',
  'linha só com espaços': '      \n',
  'comentário a 4 espaços': '    # nota\n',
  'comentário a 6 espaços': '      # nota\n',
  'comentário na coluna 0': '# nota\n',
  'vazia + comentário': '\n    # nota\n\n',
};

for (const [nome, sep] of Object.entries(SEPARADORES)) {
  test(`${nome} antes de image_divisor: 5,49 contra 5,5 continua vermelho`, () => {
    const fx = readFx(antes('image_divisor', sep, a549));
    assert.equal(fx.BRL.image_divisor, 5.5);
    assert.equal(fx.BRL.margin_floor_pct, 0.5);
    assert.equal(marginAlerts(fx).vermelhos.length, 1);
  });
  test(`${nome} antes de margin_floor_pct 2: 5,5593 continua amarelo`, () => {
    const fx = readFx(antes('margin_floor_pct', sep, valor('margin_floor_pct', '2')));
    assert.equal(fx.BRL.margin_floor_pct, 2);
    assert.equal(marginAlerts(fx).amarelos.length, 1);
  });
}

test('separadores entre fx:, BRL: e per_usd não perdem a moeda', () => {
  const t = a549
    .replace(/^( {2}fx:\n)/m, '$1\n    # moedas\n')
    .replace(/^( {4}BRL:\n)/m, '$1\n      # cotação\n');
  const fx = readFx(t);
  assert.equal(fx.BRL.per_usd, 5.49);
  assert.equal(fx.BRL.image_divisor, 5.5);
  assert.equal(marginAlerts(fx).vermelhos.length, 1);
});

test('fim de linha CRLF lê os mesmos campos', () => {
  const fx = readFx(a549.replace(/\n/g, '\r\n'));
  assert.deepEqual(fx, readFx(a549));
  assert.equal(marginAlerts(fx).vermelhos.length, 1);
});

test('comentário de fim de linha na chave da moeda e nas datas', () => {
  const t = valor('checked_at', "'2026-12-01' # fixing do BCE", a549).replace(
    /^( {4}BRL:)$/m,
    '$1 # real',
  );
  const fx = readFx(t);
  assert.equal(fx.BRL.checked_at, '2026-12-01');
  assert.equal(fx.BRL.image_divisor, 5.5);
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

// Forma que o leitor não entende derruba o sensor (exit 2 no main), em vez de
// virar "campo ausente" e calar o alarme.
const QUEBRADOS = {
  'tab na indentação': (t) => antes('image_divisor', '\t# x\n', t),
  'linha a 5 espaços': (t) => antes('image_divisor', '     solto: 1\n', t),
  'chave entre aspas': (t) => t.replace(/^ {6}image_divisor:/m, "      'image_divisor':"),
  'chave sem espaço antes do valor': (t) => t.replace(/^( {6}image_divisor:) /m, '$1'),
  'image_divisor duplicado': (t) => antes('image_divisor', '      image_divisor: 9\n', t),
  'moeda duplicada': (t) => t.replace(/^( {2}fx:\n)/m, '$1    BRL:\n      per_usd: 9\n'),
  'moeda em fluxo': (t) => t.replace(/^( {4}BRL:)$/m, '$1 {}'),
  'dois blocos fx em meta': (t) =>
    t.replace(/^( {2}fx:\n)/m, '  fx:\n    EUR:\n      per_usd: 1\n$1'),
};

for (const [nome, quebra] of Object.entries(QUEBRADOS)) {
  test(`${nome}: o leitor recusa em vez de perder campo`, () => {
    assert.throws(() => readFx(quebra(a549)), /meta\.fx/);
  });
}

// --- Transições de issue pelo run(), com o yaml real e fetch falso -----------
// Sem relógio: `now` é o meio-dia do próprio checked_at lido.
const meioDia = (t) => Date.parse(`${readFx(t).BRL.checked_at}T12:00:00Z`);
const env = { GITHUB_TOKEN: 't', REPO: REPO };
const calado = { log() {}, warn() {}, error() {} };

test('linha vazia antes do divisor + issue negativa aberta: comenta, NÃO fecha, exit 1', async () => {
  const texto = antes('image_divisor', '\n', a549);
  const { impl, chamadas } = fakeFetch({
    [LISTA]: [200, []],
    [MARGEM_LISTA]: [200, [{ number: 11 }]],
    [`POST ${BASE}/issues/11/comments`]: [201, {}],
    [MARGEM_BAIXA_LISTA]: [200, []],
  });
  const codigo = await run({ texto, now: meioDia(texto), env, fetchImpl: impl, log: calado });
  assert.equal(codigo, 1);
  assert.ok(!chamadas.some((c) => c.chave.startsWith('PATCH')));
  assert.match(chamadas[2].body.body, /vende abaixo do custo/);
});

test('linha vazia antes do piso 2 a 5,5593: abre fx-margin-low, exit 0', async () => {
  const texto = antes('margin_floor_pct', '\n', valor('margin_floor_pct', '2'));
  const { impl, chamadas } = fakeFetch({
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

test('estrutura quebrada: run rejeita antes de qualquer chamada à API', async () => {
  const { impl, chamadas } = fakeFetch({});
  await assert.rejects(
    run({ texto: QUEBRADOS['tab na indentação'](a549), now: 0, env, fetchImpl: impl, log: calado }),
    /meta\.fx/,
  );
  assert.equal(chamadas.length, 0);
});

test('margem recuperada de verdade: fecha a issue negativa (controle)', async () => {
  const { impl } = fakeFetch({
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

// --- Hipóteses do GLM, rodada 3 ----------------------------------------------
test('com outra moeda ANTES do BRL, os auxiliares editam o BRL', () => {
  const eur = '    EUR:\n      per_usd: 0.9\n      image_divisor: 0.8\n';
  const t = antes(
    'image_divisor',
    '\n',
    valor('per_usd', '5.49', REAL.replace(/^( {2}fx:\n)/m, `$1${eur}`)),
  );
  const fx = readFx(t);
  assert.equal(fx.EUR.per_usd, 0.9);
  assert.equal(fx.EUR.image_divisor, 0.8);
  assert.equal(fx.BRL.per_usd, 5.49);
  assert.equal(fx.BRL.image_divisor, 5.5);
});

test('checked_at com comentário, com e sem aspas, é a data e a idade conta', () => {
  for (const v of ["'2026-11-16' # BCE", '"2026-11-16" # BCE', '2026-11-16 # BCE']) {
    const fx = readFx(valor('checked_at', v));
    assert.equal(fx.BRL.checked_at, '2026-11-16');
    assert.equal(staleQuotes(fx, Date.parse('2026-11-24T00:01:00Z')).length, 1);
    assert.deepEqual(staleQuotes(fx, Date.parse('2026-11-23T23:59:00Z')), []);
  }
});

test('staleness_days decimal, com sinal ou texto é ilegível e vence (fail-closed)', () => {
  for (const v of ['7.5', '+7', '7d', "'7'", '']) {
    const fx = readFx(valor('staleness_days', v));
    assert.ok(Number.isNaN(fx.BRL.staleness_days), v);
    assert.match(staleQuotes(fx, Date.parse('2026-12-01T12:00:00Z'))[0], /ilegível/);
  }
  assert.equal(readFx(valor('staleness_days', '7 # semanal')).BRL.staleness_days, 7);
});

// Subconjunto deliberado: o arquivo escreve decimal simples. '+5.5', '.5' e
// '5.' são números para o js-yaml, mas aqui são ilegíveis e o job fica
// vermelho; quem os escrever lê o motivo e reescreve, em vez de o sensor
// adivinhar a notação.
test("'+5.5', '.5' e '5.' são recusados de propósito (vermelho)", () => {
  for (const v of ['+5.49', '.549', '5.']) {
    assert.match(comCampo('per_usd', v).vermelhos[0], ILEGIVEL, v);
  }
  for (const v of ['+0.5', '.5', '0.']) {
    assert.match(comPiso(v, 5.52).vermelhos[0], /margin_floor_pct deve ser número finito e > 0/, v);
  }
});

// --- Astra, rodada 4 na #387 --------------------------------------------------
// (1) Linha com recuo > 6 era aceita como continuação de QUALQUER campo: um
// image_divisor a 8 espaços sumia dentro da nota anterior, um piso a 7 caía no
// padrão, e 'per_usd: 5.5593' seguido de continuação (no YAML, a string
// '5.5593 suffix') era lido como 5,5593. (2) Moeda com divisor e sem per_usd, e
// fx vazio, viravam {} e fechavam as issues. (3) O corte do comentário ignorava
// aspas: '2026-12-01 # x' virava a data '2026-12-01 e a cotação "renovada".
const ESTRUTURA_RUIM = {
  'image_divisor a 8 espaços': (t) => noBRL(t, /^ {6}image_divisor:/m, '        image_divisor:'),
  'margin_floor_pct 2 a 7 espaços': (t) =>
    noBRL(t, /^ {6}margin_floor_pct:[^\n]*/m, '       margin_floor_pct: 2'),
  'per_usd seguido de continuação': (t) => noBRL(t, /^( {6}per_usd:[^\n]*)/m, '$1\n        suffix'),
  'checked_at seguido de continuação': (t) =>
    noBRL(t, /^( {6}checked_at:[^\n]*)/m, '$1\n        suffix'),
  'nota com continuação a 7 espaços': (t) => noBRL(t, /^( {6}note:\n)/m, '$1       solta\n'),
  'BRL sem per_usd': (t) => noBRL(t, /^ {6}per_usd:[^\n]*\n/m, ''),
  'EUR válido antes e BRL sem per_usd': (t) =>
    noBRL(
      t.replace(
        /^( {2}fx:\n)/m,
        "$1    EUR:\n      per_usd: 0.9\n      checked_at: '2026-12-01'\n      staleness_days: 7\n",
      ),
      /^ {6}per_usd:[^\n]*\n/m,
      '',
    ),
  'fx vazio': (t) => t.replace(/^( {2}fx:\n)(?:(?: {4,}[^\n]*)?\n)*/m, '$1'),
  'fx só com comentários': (t) =>
    t.replace(/^( {2}fx:\n)(?:(?: {4,}[^\n]*)?\n)*/m, '$1    # nada aqui\n\n'),
  // Astra r5 (1): chave CITADA a 8 espaços passava como continuação da nota.
  "'image_divisor' citado a 8 espaços no lugar do divisor": (t) =>
    noBRL(t, /^ {6}image_divisor:[^\n]*/m, "        'image_divisor': 5.5"),
  '"margin_floor_pct" citado a 8 espaços no lugar do piso': (t) =>
    noBRL(t, /^ {6}margin_floor_pct:[^\n]*/m, '        "margin_floor_pct": 2'),
  'divisor nu a 8 espaços depois da nota fechada': (t) =>
    noBRL(t, /^ {6}image_divisor:[^\n]*/m, '        image_divisor: 5.5'),
  'continuação sem aspas depois da nota fechada': (t) =>
    noBRL(t, /^( {6}image_divisor_note:\n(?: {8}[^\n]*\n)+)/m, '$1        solta\n'),
  'nota com aspas duplas multilinha': (t) => noBRL(t, /^( {6}note:\n {8})'([^']*)'/m, '$1"$2"'),
  'nota que não fecha as aspas': (t) => noBRL(t, /^( {6}note:\n {8}'[^\n]*)/m, "$1 'x"),
  // Astra r5 (2): o "  fx:" era procurado no arquivo todo, sem conferir o pai.
  'meta.fx em fluxo e unrelated.fx em bloco': (t) => {
    const bloco = t.match(FX_BLOCO)[0];
    return `${t.replace(FX_BLOCO, `  fx: {BRL: {per_usd: 5.49, image_divisor: 5.5}}\n`)}unrelated:\n${bloco}`;
  },
  'meta.fx em fluxo': (t) => t.replace(FX_BLOCO, '  fx: {BRL: {per_usd: 5.49}}\n'),
  'meta renomeado (sem meta.fx)': (t) => t.replace(/^meta:$/m, 'unrelated:'),
  'chave meta citada': (t) => t.replace(/^meta:$/m, "'meta':"),
  'fx citado em meta': (t) => t.replace(/^ {2}fx:$/m, "  'fx':"),
  'meta duplicado': (t) => `${t}meta:\n  x: 1\n`,
  // Campo vigiado reindentado para fora da moeda encerrava o bloco e sumia.
  'image_divisor na coluna 0': (t) => noBRL(t, /^ {6}(image_divisor:)/m, '$1'),
  'image_divisor a 2 espaços (chave de meta)': (t) => noBRL(t, /^ {6}(image_divisor:)/m, '  $1'),
  'source na coluna 0 encerrando meta': (t) => noBRL(t, /^ {6}(source:)/m, '$1'),
  // Subconjunto deliberado: fx como última chave de meta é YAML válido, mas o
  // bloco que acaba na coluna 0 é a forma do campo que fugiu; recusado.
  'meta.fx como última chave de meta': (t) => {
    const bloco = t.match(FX_BLOCO)[0];
    return t.replace(FX_BLOCO, '').replace(/^models:/m, `${bloco}models:`);
  },
  // Valor vigiado que não fecha numa linha: recusado, não lido como ilegível.
  'checked_at com aspas abertas': (t) => noBRL(t, /^( {6}checked_at:)[^\n]*/m, "$1 '2026-12-01"),
  'checked_at com lixo depois das aspas': (t) =>
    noBRL(t, /^( {6}checked_at:)[^\n]*/m, "$1 '2026-12-01' junk"),
};

test('fx de outra seção não substitui meta.fx (controle)', () => {
  const t = `${a549}unrelated:\n  fx:\n    BRL:\n      per_usd: 9.9\n      image_divisor: 1\n`;
  assert.deepEqual(readFx(t), readFx(a549));
  assert.equal(marginAlerts(readFx(t)).vermelhos.length, 1);
});

test('nota aberta na linha do campo e fechada adiante é aceita (controle)', () => {
  const t = noBRL(REAL, /^( {6}note:)\n {8}'/m, "$1 '");
  assert.notEqual(t, REAL);
  assert.deepEqual(readFx(t), readFx(REAL));
});

for (const [nome, quebra] of Object.entries(ESTRUTURA_RUIM)) {
  test(`${nome}: o leitor recusa (sensor sai com 2, nenhuma issue mexida)`, async () => {
    assert.notEqual(quebra(REAL), REAL, 'a variante não mudou o yaml');
    assert.notEqual(quebra(a549), a549, 'a variante não mudou o yaml');
    assert.throws(() => readFx(quebra(a549)), /meta\.fx/);
    const { impl, chamadas } = fakeFetch({});
    await assert.rejects(
      run({ texto: quebra(REAL), now: 0, env, fetchImpl: impl, log: calado }),
      /meta\.fx/,
    );
    assert.equal(chamadas.length, 0);
  });
}

test('EUR sem image_divisor é opcional por contrato (controle)', () => {
  const eur =
    "    EUR:\n      per_usd: 0.9\n      checked_at: '2026-12-01'\n      staleness_days: 7\n";
  const fx = readFx(REAL.replace(/^( {2}fx:\n)/m, `$1${eur}`));
  assert.equal(fx.EUR.per_usd, 0.9);
  assert.ok(!('image_divisor' in fx.EUR));
  assert.deepEqual(marginAlerts({ EUR: fx.EUR }), { vermelhos: [], amarelos: [] });
});

test('nota multilinha a 8 espaços continua aceita (controle do yaml real)', () => {
  assert.match(REAL, /^ {6}note:\n {8}'/m);
  assert.equal(readFx(REAL).BRL.image_divisor, 5.5);
});

const NOVO_DIA = Date.parse('2026-12-01T12:00:00Z');
const idade = (v) => staleQuotes(readFx(valor('checked_at', v)), NOVO_DIA);

for (const v of [
  "'2026-12-01 # not a comment'",
  '"2026-12-01 # not a comment"',
  "'2026-02-30'",
  "'2026-12-01T00:00:00Z'",
  "'01/12/2026'",
]) {
  test(`checked_at ${v} é ilegível e vence`, () => {
    assert.match(idade(v)[0], /ilegível/);
  });
}

for (const v of [
  "'2026-12-01'",
  '"2026-12-01"',
  '2026-12-01',
  "'2026-12-01' # BCE",
  '2026-12-01 # BCE',
]) {
  test(`checked_at ${v} é a data de 01/12 (controle)`, () => {
    assert.deepEqual(idade(v), []);
  });
}

test("aspas no número continuam ilegíveis, mesmo com '#' dentro", () => {
  assert.match(comCampo('per_usd', "'5.49 # x'").vermelhos[0], ILEGIVEL);
  assert.match(comCampo('image_divisor', '"5.5"').vermelhos[0], ILEGIVEL);
});

test('checked_at com # entre aspas e issue de idade aberta: comenta, NÃO fecha, exit 1', async () => {
  const texto = valor('checked_at', "'2026-12-01 # not a comment'");
  const { impl, chamadas } = fakeFetch({
    [LISTA]: [200, [{ number: 4 }]],
    [`POST ${BASE}/issues/4/comments`]: [201, {}],
    [MARGEM_LISTA]: [200, []],
    [MARGEM_BAIXA_LISTA]: [200, []],
  });
  assert.equal(await run({ texto, now: NOVO_DIA, env, fetchImpl: impl, log: calado }), 1);
  assert.ok(!chamadas.some((c) => c.chave.startsWith('PATCH')));
});
