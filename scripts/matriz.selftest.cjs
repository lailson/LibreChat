#!/usr/bin/env node
// Offline fixtures reproduce the persisted error contract, not live credentials.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { classificar, criarTeto, estimar, planejarCasos, textoSeguro } = require('./lib/matriz.cjs');
const fixtures = require('./sentinelas/fixtures/matriz-erros.json');
for (const fixture of fixtures) {
  test(fixture.nome, () => {
    const turno = fixture.messages
      ? require('./lib/smoke.cjs').vereditoDaResposta(fixture.messages, fixture.messages[0])
      : fixture.turno;
    const v = classificar(turno);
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
test('each spec includes preset, function variants, UI efforts and native search', () => {
  const casos = planejarCasos(
    { preset: { endpoint: 'DeepSeek', model: 'deepseek' } },
    { web: true, esforcos: ['low'], visao: true },
  );
  assert.equal(casos.length, 8);
  assert.equal(casos.find((c) => c.id === 'funcao_cc').parametros.useResponsesApi, false);
  assert.equal(casos.find((c) => c.id === 'web').parametros.web_search, true);
  assert.equal(casos.find((c) => c.id === 'raciocinio-low').parametros.reasoning_effort, 'low');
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
test('matrix never calls a model with unknown pricing and records all planned cells', async () => {
  let chamadas = 0;
  const r = await executarMatriz({
    catalogo: [{ name: 'a', preset: { endpoint: 'custom', model: 'a' } }],
    modelos: { custom: ['a'] },
    preco: () => null,
    permissaoBusca: true,
    descobrir: async () => ({ web: true, esforcos: ['low'], visao: true }),
    executar: async () => {
      chamadas++;
    },
  });
  assert.equal(chamadas, 0);
  assert.equal(r.celulas.length, 8);
  assert.ok(r.celulas.every((c) => c.veredito === 'nao_verificado'));
});
test('overflow stops all remaining cases and models, including cheaper ones', async () => {
  let chamadas = 0;
  const r = await executarMatriz({
    teto: 0.01,
    catalogo: ['a', 'b'].map((name) => ({ name, preset: { endpoint: 'custom', model: name } })),
    modelos: { custom: ['a', 'b'] },
    preco: () => ({ prompt: 10, completion: 10 }),
    permissaoBusca: true,
    descobrir: async () => ({ web: true, esforcos: ['low'], visao: true }),
    executar: async () => {
      chamadas++;
    },
  });
  assert.equal(chamadas, 0);
  assert.equal(r.celulas.length, 16);
  assert.ok(r.celulas.every((c) => c.detalhe === 'teto'));
});
test('cleanup failure stops subsequent calls and survives in both artifacts', async () => {
  let chamadas = 0;
  const r = await executarMatriz({
    catalogo: [{ name: 'a', preset: { endpoint: 'custom', model: 'a' } }],
    modelos: { custom: ['a'] },
    preco: () => ({ prompt: 1, completion: 1 }),
    permissaoBusca: true,
    descobrir: async () => ({ web: true, esforcos: ['low'], visao: true }),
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
    urlAlvo: 'https://app.labschat.ai',
    modelos: { custom: ['a'] },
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
test('each UI effort is a separate cell and a refusal is never overwritten', async () => {
  const r = await executarMatriz({
    catalogo: [{ name: 'a', preset: { endpoint: 'custom', model: 'a' } }],
    modelos: { custom: ['a'] },
    preco: () => ({ prompt: 1, completion: 1 }),
    permissaoBusca: true,
    descobrir: async () => ({ esforcos: ['minimal', 'low', 'medium'] }),
    executar: async (_spec, caso) => ({
      modelo: 'a',
      turno:
        caso.parametros.reasoning_effort === 'minimal'
          ? fixtures[0].turno
          : {
              ok: true,
              texto: 'OK',
              resposta: {
                model: 'a',
                content: [{ type: 'tool_call', tool_call: { name: 'calculator', output: '323' } }],
              },
            },
    }),
  });
  const cells = r.celulas.filter((c) => c.caso.startsWith('raciocinio-'));
  assert.deepEqual(
    cells.map((c) => c.caso),
    ['raciocinio-minimal', 'raciocinio-low', 'raciocinio-medium'],
  );
  assert.deepEqual(
    cells.map((c) => c.veredito),
    ['recusado_provedor', 'ok', 'ok'],
  );
});
test('safety caps are hard limits', () => {
  const t = criarTeto(1000);
  assert.equal(t.reservar(10.01), false);
  const calls = criarTeto(10);
  let n = 0;
  while (calls.reservar(0)) n++;
  assert.equal(n, 100);
  assert.equal(estimar({ prompt: 6, completion: 6 }, { entrada: 1, saida: 1, chamadas: 1 }), null);
});
test('search requires actual evidence and local errors are refusals', () => {
  const turn = { ok: true, resposta: { model: 'a', content: [] } };
  assert.equal(classificar(turn, { modelo: 'a', busca: true }).veredito, 'nao_verificado');
  turn.resposta.attachments = [{ web_search: { results: [{ url: 'https://example.com' }] } }];
  assert.equal(classificar(turn, { modelo: 'a', busca: true }).veredito, 'ok');
  for (const type of [
    'google_tool_conflict',
    'model_not_found',
    'model_stream_closed',
    'illegal_model_request',
  ])
    assert.equal(classificar({ erro: JSON.stringify({ type }) }).veredito, 'recusado_local');
});
test('secret formats include organization and provider credentials', () => {
  assert.doesNotMatch(
    textoSeguro('org-abc ***abcdef AIzaabc/xyz sk-ant-abc/xyz'),
    /org-|abcdef|AIza|sk-ant|xyz/,
  );
});
test('runner rejects other tenants before loading a browser and never writes credentials', () => {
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
        SMOKE_CANARY_URL: 'https://customer.labschat.ai',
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
    modelos: { 'requesty-extras': [model] },
    preco: () => ({ prompt: 2.52, completion: 12.6 }),
    permissaoBusca: true,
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

function tenantHarness({ intercept = true, upload = true } = {}) {
  const calls = [];
  let agent, handler, posted;
  const api = async (method, url, opts) => {
    calls.push({ method, url, opts });
    let body = {};
    if (method === 'POST' && url === '/api/agents') {
      agent = { ...opts.json, id: 'agent_test' };
      body = agent;
    }
    if (url.endsWith('/expanded')) body = agent;
    if (url === '/api/agents/chat/active') body = { activeJobIds: [] };
    if (url === '/api/files') body = [{ file_id: 'image-1', filepath: '/own-image' }];
    return { status: 200, corpo: JSON.stringify(body), tipo: 'application/json' };
  };
  const page = {
    on() {},
    off() {},
    async route(_glob, fn) {
      handler = fn;
    },
    async unroute() {},
    locator() {
      return {
        first() {
          return this;
        },
        async setInputFiles(file) {
          calls.push({ file });
        },
      };
    },
    async waitForResponse() {
      return {
        url: () => '/api/files/images',
        ok: () => upload,
        text: async () => JSON.stringify({ file_id: 'image-1' }),
        headers: () => ({ 'content-type': 'application/json' }),
      };
    },
  };
  const executar = executorDoTenant({
    page,
    api,
    modelos: { custom: ['a'] },
    urlAlvo: 'https://app.labschat.ai',
    fim: Infinity,
    conversarFn: async (_page, _api, options) => {
      calls.push({ consulta: options.consulta });
      await options.preparar?.();
      if (intercept)
        await handler({
          request: () => ({
            method: () => 'POST',
            postDataJSON: () => ({ files: [{ file_id: 'image-1' }] }),
          }),
          continue: async ({ postData }) => {
            posted = JSON.parse(postData);
          },
          abort: async () => {
            throw new Error('aborted');
          },
        });
      return {
        ok: true,
        conversaId: 'ours',
        resposta: { model: options.consulta.startsWith('spec=') ? 'a' : 'agent_test', content: [] },
      };
    },
  });
  return { executar, calls, posted: () => posted };
}
test('vision attaches a real PNG, never an image_vision tool, and cleans the upload', async () => {
  const h = tenantHarness();
  const result = await h.executar(
    { preset: { endpoint: 'custom', model: 'a' } },
    planejarCasos({}, {}).find((c) => c.id === 'visao'),
  );
  assert.equal(result.motivo, undefined);
  assert.equal(h.posted().isTemporary, true);
  assert.deepEqual(
    h.calls.find((c) => c.url === '/api/agents' && c.method === 'POST').opts.json.tools,
    [],
  );
  assert.equal(
    h.calls
      .find((c) => c.file)
      .file.buffer.subarray(1, 4)
      .toString(),
    'PNG',
  );
  assert.ok(h.calls.some((c) => c.method === 'DELETE' && c.url === '/api/files'));
});
test('missing interception can never produce a green cell', async () => {
  const h = tenantHarness({ intercept: false });
  const result = await h.executar(
    { preset: { endpoint: 'custom', model: 'a' } },
    planejarCasos({}, {}).find((c) => c.id === 'simples'),
  );
  assert.equal(result.motivo, 'rota temporária não interceptada');
});
test('preset chat keeps all default model options and creates no agent', async () => {
  const h = tenantHarness();
  const spec = {
    name: 'my-spec',
    preset: {
      endpoint: 'custom',
      model: 'a',
      web_search: true,
      reasoning_summary: 'auto',
      verbosity: 'low',
      useResponsesApi: true,
    },
  };
  await h.executar(
    spec,
    planejarCasos(spec).find((c) => c.id === 'preset'),
  );
  assert.ok(h.calls.some((c) => c.consulta === 'spec=my-spec'));
  for (const [key, value] of Object.entries(spec.preset)) assert.deepEqual(h.posted()[key], value);
  assert.equal(
    h.calls.some((c) => c.method === 'POST' && c.url === '/api/agents'),
    false,
  );
  const f = planejarCasos(spec).find((c) => c.id === 'funcao');
  await h.executar(spec, f);
  assert.equal(
    h.calls.find((c) => c.method === 'POST' && c.url === '/api/agents').opts.json.model_parameters
      .useResponsesApi,
    true,
  );
});
test('unlisted models never create agents; illegal model stops the whole round', async () => {
  const h = tenantHarness();
  await h.executar({ preset: { endpoint: 'custom', model: 'missing' } }, planejarCasos({})[0]);
  assert.equal(h.calls.length, 0);
  let count = 0;
  const r = await executarMatriz({
    catalogo: [{ name: 'a', preset: { endpoint: 'custom', model: 'a' } }],
    modelos: { custom: ['a'] },
    preco: () => ({ prompt: 1, completion: 1 }),
    descobrir: async () => ({ web: true }),
    executar: async () => {
      count++;
      return { turno: { erro: '{"type":"illegal_model_request"}' } };
    },
  });
  assert.equal(count, 1);
  assert.equal(r.celulas[0].veredito, 'recusado_local');
});
test('search permission is checked before calls, including default preset search', async () => {
  const called = [];
  const r = await executarMatriz({
    catalogo: [{ name: 'a', preset: { endpoint: 'custom', model: 'a', web_search: true } }],
    modelos: { custom: ['a'] },
    preco: () => ({ prompt: 1, completion: 1 }),
    descobrir: async () => ({ web: true }),
    executar: async (_s, c) => {
      called.push(c.id);
      return {};
    },
  });
  assert.equal(called.length, 0);
  assert.ok(
    r.celulas.every(
      (c) => c.detalhe === 'sem permissão de busca' || c.veredito === 'nao_suportado',
    ),
  );
});
test('pricing snapshot is current, dated and rejects unknown rates', () => {
  const p = require('./lib/precos.cjs');
  p.validarTabela();
  assert.equal(p.precoDoModelo('missing-model-xyz'), null);
  assert.deepEqual(p.precoDoModelo('gemini-4-carbon', Date.parse('2026-11-25')), {
    prompt: 2,
    completion: 10,
  });
  assert.deepEqual(p.precoDoModelo('gemini-4-carbon', Date.parse('2026-12-02')), {
    prompt: 4,
    completion: 20,
  });
  assert.ok(p.reservaBusca({ preset: { model: 'gemini-4-carbon' } }) > 1);
});
test('E20 covers sabiazinho tools in Chat Completions, not Responses', () => {
  const { cobertura } = require('./lib/casos.cjs');
  assert.equal(
    cobertura([{ origem: 'D17', spec: 'sabiazinho-4', caso: 'D17-1', veredito: 'ok' }])
      .empiricas[19].estado,
    'nao_coberta',
  );
  assert.equal(
    cobertura([
      { origem: 'F02', spec: 'sabiazinho-4', caso: 'funcao_cc', veredito: 'recusado_local' },
    ]).empiricas[19].estado,
    'coberta',
  );
});
test('effort labels come from translations including max, none and auto', () => {
  const nomes = require('./lib/matriz.cjs').nomesEsforco();
  for (const lang of ['en', 'pt-BR']) {
    const t = require(`../client/src/locales/${lang}/translation.json`);
    for (const value of ['max', 'none', 'auto'])
      assert.equal(nomes[t[`com_ui_${value}`].toLowerCase()], value === 'auto' ? '' : value);
  }
});
test('discovery waits for agent panel and settings even with conversation parameters disabled', async () => {
  const waited = [];
  let index = 0;
  const page = {
    goto: async () => {},
    waitForSelector: async () => {},
    waitForFunction: async () => {},
    locator: (selector) => ({
      first() {
        return this;
      },
      waitFor: async () => {
        waited.push(selector);
      },
      getAttribute: async () => 'false',
      click: async () => {},
      isVisible: async () =>
        selector.includes('web_search') || selector.includes('reasoning_effort'),
      isEnabled: async () => true,
      press: async (key) => {
        index = key === 'Home' ? 0 : Math.min(index + 1, 2);
      },
      inputValue: async () => ['Nenhum', 'Baixo', 'Máx'][index],
    }),
  };
  const deleted = [];
  const api = async (method, url) => {
    if (method === 'DELETE') deleted.push(url);
    return { status: 200, corpo: '{"id":"own"}' };
  };
  const r = await require('./lib/matriz.cjs').descobrirControles(
    page,
    'https://app.labschat.ai',
    { preset: { endpoint: 'custom', model: 'a' } },
    { api, modelos: { custom: ['a'] }, config: { interface: { parameters: false } } },
  );
  assert.deepEqual(r.esforcos, ['none', 'low', 'max']);
  assert.equal(r.visao, true);
  assert.equal(r.web, true);
  assert.equal(r.painelConversa, false);
  assert.ok(waited.includes('[data-testid="nav-panel-agents"]'));
  assert.ok(waited.some((s) => s.includes('max_tokens')));
  assert.deepEqual(deleted, ['/api/agents/own']);
});
test('unavailable reasoning controls still leave an explicit coverage cell', () => {
  const cell = planejarCasos({ preset: { model: 'a' } }, { esforcos: [] }).find(
    (c) => c.id === 'raciocinio',
  );
  assert.equal(cell.suportado, false);
});
