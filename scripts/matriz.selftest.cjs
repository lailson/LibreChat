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
  assert.equal(
    classificar(turno, { modelo: 'agent_test', ferramenta: 'calculator' }).veredito,
    'nao_verificado',
  );
  turno.resposta.content.push({
    type: 'tool_call',
    tool_call: { name: 'calculator', output: '2' },
  });
  assert.equal(
    classificar(turno, { modelo: 'agent_test', ferramenta: 'calculator' }).veredito,
    'ok',
  );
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
  for (const rate of [
    undefined,
    {},
    { prompt: -1, completion: 1 },
    { prompt: 1, completion: Infinity },
  ]) {
    assert.equal(estimar(rate, { entrada: 100, saida: 10, chamadas: 2 }), null);
  }
  assert.equal(
    estimar({ prompt: 2, completion: 10 }, { entrada: 1000, saida: 100, chamadas: 2 }),
    0.006,
  );
  for (const limit of [0, -1, Infinity, NaN]) assert.throws(() => criarTeto(limit));
  assert.throws(() => criarTeto(5).reservar(NaN));
});
test('every model gets six cells including Luna without Responses and custom web search', () => {
  const casos = planejarCasos(
    { preset: { endpoint: 'DeepSeek', model: 'deepseek' } },
    { web: true, esforco: 'low', visao: true },
  );
  assert.equal(casos.length, 6);
  assert.equal(casos.find((c) => c.id === 'funcao').parametros.useResponsesApi, false);
  assert.equal(casos.find((c) => c.id === 'web').parametros.web_search, true);
  assert.equal(casos.find((c) => c.id === 'raciocinio').parametros.reasoning_effort, 'low');
  assert.equal(planejarCasos({}, {}).find((c) => c.id === 'web').suportado, false);
});
test('report text redacts credentials, bearer, url queries and markdown delimiters', () => {
  const out = textoSeguro(
    'Bearer abc.def.ghi password=secret sk-abcdef123456 https://x.test/?token=private\nsecond',
    ['secret'],
  );
  for (const secret of ['abc.def.ghi', 'secret', 'sk-abcdef123456', 'private', 'second'])
    assert.equal(out.includes(secret), false);
});

const { executarMatriz, executorDoTenant, relatorioMarkdown } = require('./lib/matriz.cjs');
test('matrix never calls a model with unknown pricing and records six cells each', async () => {
  let chamadas = 0;
  const r = await executarMatriz({
    catalogo: [{ name: 'a', preset: { endpoint: 'custom', model: 'a' } }],
    tokenConfig: {},
    descobrir: async () => ({ web: true, esforco: 'low', visao: true }),
    executar: async () => {
      chamadas++;
    },
  });
  assert.equal(chamadas, 0);
  assert.equal(r.celulas.length, 6);
  assert.ok(r.celulas.every((c) => c.veredito === 'nao_verificado'));
});
test('overflow stops all remaining cases and models, including cheaper ones', async () => {
  let chamadas = 0;
  const r = await executarMatriz({
    teto: 0.01,
    catalogo: ['a', 'b'].map((name) => ({ name, preset: { endpoint: 'custom', model: name } })),
    tokenConfig: {
      custom: {
        a: { context: 100000, prompt: 10, completion: 10 },
        b: { context: 100, prompt: 0, completion: 0 },
      },
    },
    descobrir: async () => ({ web: true, esforco: 'low', visao: true }),
    executar: async () => {
      chamadas++;
    },
  });
  assert.equal(chamadas, 0);
  assert.equal(r.celulas.length, 12);
  assert.ok(r.celulas.every((c) => c.detalhe === 'teto'));
});
test('cleanup failure stops subsequent calls and survives in both artifacts', async () => {
  let chamadas = 0;
  const r = await executarMatriz({
    catalogo: [{ name: 'a', preset: { endpoint: 'custom', model: 'a' } }],
    tokenConfig: { custom: { a: { context: 1000, prompt: 1, completion: 1 } } },
    descobrir: async () => ({ web: true, esforco: 'low', visao: true }),
    executar: async () => {
      chamadas++;
      return { turno: {}, limpeza: ['agent_test ainda existe'] };
    },
  });
  assert.equal(chamadas, 1);
  assert.equal(r.limpeza.length, 1);
  assert.match(relatorioMarkdown(r), /Limpeza incompleta/);
  assert.ok(r.celulas.slice(1).every((c) => c.veredito === 'nao_verificado'));
});
test('tenant executor removes its agent, file and conversation after a provider rejection', async () => {
  const calls = [];
  const api = async (method, url, opts) => {
    calls.push({ method, url, opts });
    let body = {};
    if (method === 'POST' && url === '/api/agents') body = { id: 'agent_test' };
    if (method === 'GET' && url.endsWith('/expanded'))
      body = {
        id: 'agent_test',
        provider: 'custom',
        model: 'a',
        model_parameters: { max_tokens: 128, maxOutputTokens: 128, maxContextTokens: 8192 },
        recursion_limit: 4,
        tools: [],
        tool_resources: { context: { file_ids: ['f'] } },
      };
    if (method === 'POST' && url === '/api/files') body = { file_id: 'f', filepath: '/f' };
    if (method === 'GET' && url === '/api/files')
      body = [
        { file_id: 'f', filepath: '/f' },
        { file_id: 'someone-else', filepath: '/keep' },
      ];
    if (url === '/api/agents/chat/active') body = { activeJobIds: [] };
    return { status: 200, tipo: 'application/json', corpo: JSON.stringify(body) };
  };
  const page = { on: () => {}, off: () => {}, route: async () => {}, unroute: async () => {} };
  const executar = executorDoTenant({
    page,
    api,
    urlAlvo: 'https://canary.example',
    fim: Infinity,
    conversarFn: async () => ({ conversaId: 'ours', erro: fixtures[0].turno.erro }),
  });
  const result = await executar(
    { preset: { endpoint: 'custom', model: 'a' } },
    planejarCasos({}, {}).find((c) => c.id === 'contexto'),
  );
  assert.equal(result.turno.conversaId, 'ours');
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.url === '/api/agents/agent_test'));
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.url === '/api/convos'));
  assert.deepEqual(
    calls.find((c) => c.method === 'DELETE' && c.url === '/api/files').opts.json.files,
    [{ file_id: 'f', filepath: '/f' }],
  );
  assert.deepEqual(result.limpeza, []);
});
test('reasoning finds the smallest accepted UI effort and budgets each attempt', async () => {
  const efforts = [];
  const r = await executarMatriz({
    catalogo: [{ name: 'a', preset: { endpoint: 'custom', model: 'a' } }],
    tokenConfig: { custom: { a: { context: 1000, prompt: 1, completion: 1 } } },
    descobrir: async () => ({ esforco: 'minimal', esforcos: ['minimal', 'low', 'medium'] }),
    executar: async (_spec, caso) => {
      const effort = caso.parametros.reasoning_effort;
      if (caso.id === 'raciocinio') efforts.push(effort);
      return {
        modelo: 'a',
        turno:
          effort === 'minimal'
            ? fixtures[0].turno
            : {
                ok: true,
                texto: 'LONTRA-CARMIM-8356',
                resposta: {
                  model: 'a',
                  content: [
                    { type: 'tool_call', tool_call: { name: 'calculator', output: '323' } },
                  ],
                },
              },
      };
    },
  });
  assert.deepEqual(efforts, ['minimal', 'low']);
  const c = r.celulas.find((cell) => cell.caso === 'raciocinio');
  assert.equal(c.veredito, 'ok');
  assert.equal(c.tentativas.length, 2);
  assert.equal(c.tentativas[0].status, 400);
  assert.equal(
    c.reservaUSD,
    2 * estimar({ prompt: 1, completion: 1 }, { entrada: 1000, saida: 1024, chamadas: 4 }),
  );
});
test('reasoning uses each provider UI parameter name', () => {
  for (const campoEsforco of ['effort', 'thinkingLevel']) {
    const c = planejarCasos({}, { esforco: 'low', campoEsforco }).find(
      (cell) => cell.id === 'raciocinio',
    );
    assert.equal(c.parametros[campoEsforco], 'low');
    assert.equal(c.parametros.reasoning_effort, undefined);
  }
});
test('runner rejects missing canary before loading a browser and never writes credentials', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matriz-offline-'));
  try {
    const result = spawnSync(process.execPath, [path.join(__dirname, 'matriz.cjs')], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        MATRIZ_ARTIFACT_DIR: dir,
        SMOKE_USER: 'private-user',
        SMOKE_PASS: 'private-password',
      },
    });
    assert.equal(result.status, 2);
    const json = fs.readFileSync(path.join(dir, 'matriz.json'), 'utf8');
    assert.match(json, /indisponível/);
    assert.doesNotMatch(json + result.stdout + result.stderr, /private-user|private-password/);
    assert.match(fs.readFileSync(path.join(dir, 'matriz.md'), 'utf8'), /incompleta/);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});
test('documentary registry covers twenty required scenarios and thirty-three empirical checks', () => {
  const { documentais, cobertura, INVALIDAS } = require('./lib/casos.cjs');
  assert.equal(INVALIDAS.length, 20);
  const luna = documentais({ name: 'gpt-5.6-luna' });
  assert.ok(luna.some((c) => c.origem === 'D20' && c.omitir.includes('reasoning_effort')));
  for (const name of ['gpt-5.4', 'gpt-5.4-mini']) {
    const c = documentais({ name }).find((v) => v.origem === 'D01');
    assert.equal(c.parametros.useResponsesApi, false);
    assert.equal(c.parametros.reasoning_effort, 'medium');
    assert.equal(c.ferramenta, 'calculator');
  }
  for (const name of ['extras-requesty-gpt-6-1-sol', 'extras-requesty-gpt-6-luna']) {
    const casos = documentais({ name }).filter((c) => c.origem === 'D03');
    assert.deepEqual(
      casos.map((c) => c.parametros.useResponsesApi),
      [false, true],
    );
  }
  for (const name of ['or-glm-5-3', 'extras-requesty-deepseek-v4-pro'])
    assert.ok(documentais({ name }).some((c) => c.origem === 'D06' && c.tipo === 'visao'));
  const report = cobertura([]);
  assert.equal(report.invalidas.length, 20);
  assert.equal(report.empiricas.length, 33);
  assert.ok(report.empiricas.every((e) => e.estado === 'nao_coberta' && e.motivo));
});
test('live plan uses Requesty runtime model and records both Responses variants and coverage', async () => {
  const model = 'azure/gpt-6.1-sol@swedencentral';
  const calls = [];
  const result = await executarMatriz({
    catalogo: [
      { name: 'extras-requesty-gpt-6-1-sol', preset: { endpoint: 'requesty-extras', model } },
    ],
    tokenConfig: {
      'requesty-extras': { [model]: { context: 272000, prompt: 2.52, completion: 12.6 } },
    },
    descobrir: async () => ({}),
    executar: async (spec, caso) => {
      calls.push({ model: spec.preset.model, caso });
      return {
        modelo: 'agent_test',
        turno: {
          ok: true,
          texto: 'LONTRA-CARMIM-8356',
          resposta: {
            model: 'agent_test',
            content: [{ type: 'tool_call', tool_call: { name: 'calculator', output: '323' } }],
          },
        },
      };
    },
  });
  assert.ok(calls.length > 0 && calls.every((c) => c.model === model && c.caso.entrada === 8192));
  assert.deepEqual(
    calls.filter((c) => c.caso.origem === 'D03').map((c) => c.caso.parametros.useResponsesApi),
    [false, true],
  );
  assert.equal(result.cobertura.invalidas.length, 20);
  assert.equal(result.cobertura.empiricas.length, 33);
  assert.match(relatorioMarkdown(result), /E33/);
  assert.ok(result.reservado <= 5);
});
