#!/usr/bin/env node
// Offline fixtures reproduce the persisted error contract, not live credentials.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { classificar, criarTeto, estimar, planejarCasos, textoSeguro } = require('./lib/matriz.cjs');
const fixtures = require('./sentinelas/fixtures/matriz-erros.json');
for (const fixture of fixtures) {
  test(fixture.nome, () => {
    const v = classificar(fixture.turno);
    assert.equal(v.veredito, fixture.veredito);
    assert.equal(v.status, fixture.status);
  });
}
test('successful response requires model identity and tool evidence', () => {
  const turno = { ok: true, resposta: { model: 'agent_test', content: [] } };
  assert.equal(classificar(turno, { modelo: 'different' }).veredito, 'nao_verificado');
  assert.equal(classificar(turno, { modelo: 'agent_test', ferramenta: 'calculator' }).veredito, 'nao_verificado');
  turno.resposta.content.push({ type: 'tool_call', tool_call: { name: 'calculator', output: '2' } });
  assert.equal(classificar(turno, { modelo: 'agent_test', ferramenta: 'calculator' }).veredito, 'ok');
});
test('budget reserves failures too and latches after first overflow', () => {
  const teto = criarTeto(5);
  assert.equal(teto.reservar(4), true);
  assert.equal(teto.reservar(1), true);
  assert.equal(teto.reservar(0.01), false);
  assert.equal(teto.reservar(0), false);
  assert.equal(teto.gasto, 5);
});
test('missing, negative and nonfinite prices never become free calls', () => {
  for (const rate of [undefined, {}, { prompt: -1, completion: 1 }, { prompt: 1, completion: Infinity }]) {
    assert.equal(estimar(rate, { entrada: 100, saida: 10, chamadas: 2 }), null);
  }
  assert.equal(estimar({ prompt: 2, completion: 10 }, { entrada: 1000, saida: 100, chamadas: 2 }), 0.006);
  for (const limit of [0, -1, Infinity, NaN]) assert.throws(() => criarTeto(limit));
  assert.throws(() => criarTeto(5).reservar(NaN));
});
test('every model gets six cells including Luna without Responses and custom web search', () => {
  const casos = planejarCasos({ preset: { endpoint: 'DeepSeek', model: 'deepseek' } }, { web: true, esforco: 'low', visao: true });
  assert.equal(casos.length, 6);
  assert.equal(casos.find((c) => c.id === 'funcao').parametros.useResponsesApi, false);
  assert.equal(casos.find((c) => c.id === 'web').parametros.web_search, true);
  assert.equal(casos.find((c) => c.id === 'raciocinio').parametros.reasoning_effort, 'low');
  assert.equal(planejarCasos({}, {}).find((c) => c.id === 'web').suportado, false);
});
test('report text redacts credentials, bearer, url queries and markdown delimiters', () => {
  const out = textoSeguro('Bearer abc.def.ghi password=secret sk-abcdef123456 https://x.test/?token=private\nsecond', ['secret']);
  for (const secret of ['abc.def.ghi', 'secret', 'sk-abcdef123456', 'private', 'second']) assert.equal(out.includes(secret), false);
});
