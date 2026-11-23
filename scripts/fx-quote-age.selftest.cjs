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
const { ISSUE_LABEL, readFx, staleQuotes, reportIssue } = require('./fx-quote-age.cjs');

const TABELA = path.join(__dirname, '..', 'pricing', 'provider-costs.yaml');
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

// A régua do spec antigo, sem mudança: idade até o FIM do dia UTC, então
// conferida no dia 16 com 7 dias vale até o dia 22 inteiro.
test('o último dia válido passa; o seguinte vence', () => {
  assert.deepEqual(staleQuotes(linha('2026-11-16'), Date.parse('2026-11-22T23:59:00Z')), []);
  assert.deepEqual(staleQuotes(linha('2026-11-16'), Date.parse('2026-11-23T00:01:00Z')), [
    'BRL: cotação de 7d (checked_at 2026-11-16, vence em 7d)',
  ]);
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
