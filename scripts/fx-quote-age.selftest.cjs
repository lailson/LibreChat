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
  FOLGA_SENSOR_DIAS,
  readFx,
  staleQuotes,
  reportIssue,
} = require('./fx-quote-age.cjs');

const TABELA = path.join(__dirname, '..', 'pricing', 'provider-costs.yaml');
const WORKFLOW = path.join(__dirname, '..', '.github', 'workflows', 'labschat-fx-quote-age.yml');
const REPO = 'acme/repo';
const BASE = `https://api.github.com/repos/${REPO}`;
const LISTA = `GET ${BASE}/issues?state=open&labels=${ISSUE_LABEL}&per_page=10`;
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
