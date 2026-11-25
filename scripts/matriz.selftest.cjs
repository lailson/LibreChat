#!/usr/bin/env node
// Synthetic GET /api/messages templates, not authenticated production captures.
// Real redacted bodies will come from MATRIZ_GRAVAR in the first coordinator-approved round.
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
test('budget reserves failures too and stops when fully consumed', () => {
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
    casos: 'todos',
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
test('all cells stay unverified when none fit the available budget', async () => {
  let chamadas = 0;
  const r = await executarMatriz({
    casos: 'todos',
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
    casos: 'todos',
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
    casos: 'todos',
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
  for (const type of ['google_tool_conflict'])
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
    casos: 'todos',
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

function tenantHarness({ intercept = true, upload = true, gravarMensagens, turno } = {}) {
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
    if (url.startsWith('/api/messages/'))
      body = [{ content: [{ type: 'text', text: '8356 proj_private sk-private123' }] }];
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
    gravarMensagens,
    conversarFn: async (_page, _api, options) => {
      await _api('GET', '/api/messages/ours');
      calls.push({ consulta: options.consulta });
      await options.preparar?.();
      if (intercept)
        await handler({
          request: () => ({
            method: () => 'POST',
            headers: () => ({}),
            url: () =>
              `https://app.labschat.ai/api/agents/chat/${options.consulta.startsWith('spec=') ? 'custom' : 'agents'}`,
            postDataJSON: () => ({ files: [{ file_id: 'image-1' }] }),
          }),
          continue: async ({ postData }) => {
            posted = JSON.parse(postData);
          },
          abort: async () => {
            throw new Error('aborted');
          },
        });
      if (turno) return { ...turno, conversaId: 'ours' };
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
    casos: 'todos',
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
  assert.equal(r.celulas[0].veredito, 'nao_verificado');
});
test('search permission is checked before calls, including default preset search', async () => {
  const called = [];
  const r = await executarMatriz({
    casos: 'todos',
    catalogo: [{ name: 'a', preset: { endpoint: 'custom', model: 'a', web_search: true } }],
    modelos: { custom: ['a'] },
    preco: () => ({ prompt: 1, completion: 1 }),
    descobrir: async () => ({ web: true }),
    executar: async (_s, c) => {
      called.push(c.id);
      return {};
    },
  });
  assert.ok(called.length > 0 && !called.includes('preset') && !called.includes('web'));
  assert.ok(
    r.celulas
      .filter((c) => ['preset', 'web'].includes(c.caso))
      .every((c) => c.detalhe === 'sem permissão de busca'),
  );
});
test('pricing snapshot is current, dated and rejects unknown rates', () => {
  const p = require('./lib/precos.cjs');
  p.validarTabela();
  assert.deepEqual(p.precoDoModelo('missing-model-xyz'), {
    prompt: 15,
    completion: 75,
    preco_estimado: true,
  });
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
  assert.equal(r.visao, undefined);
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

test('round 3: infrastructure is not a compatibility refusal', () => {
  for (const error of [
    { type: 'token_balance' },
    { type: 'model_stream_closed' },
    { type: 'model_stream_stalled' },
    ...[401, 403, 429, 500, 503].map((status) => ({ type: 'upstream_model_error', status })),
  ]) {
    const v = classificar({ erro: JSON.stringify(error) });
    assert.equal(v.veredito, 'nao_verificado');
    assert.match(v.detalhe, /infra/);
  }
  assert.equal(
    classificar({ erro: JSON.stringify({ type: 'model_not_found', status: 404 }) }).veredito,
    'recusado_provedor',
  );
});
test('round 3: agent cells never inherit native search', async () => {
  const h = tenantHarness({ turno: fixtures[0].turno });
  const spec = {
    name: 'gpt-5.6-luna',
    preset: { endpoint: 'custom', model: 'a', web_search: true, useResponsesApi: false },
  };
  const c = require('./lib/casos.cjs')
    .documentais(spec)
    .find((c) => c.id === 'D01-1');
  const result = await h.executar(spec, c);
  const params = h.calls.find((c) => c.method === 'POST' && c.url === '/api/agents').opts.json
    .model_parameters;
  assert.notEqual(params.web_search, true);
  assert.equal(h.posted().web_search, false);
  assert.equal(classificar(result.turno).veredito, 'recusado_provedor');
});
test('round 3: conservative price is exact-only and flagged', () => {
  const { precoDoModelo } = require('./lib/precos.cjs');
  assert.deepEqual(precoDoModelo('vendor/gemini-4-carbon'), {
    prompt: 15,
    completion: 75,
    preco_estimado: true,
  });
});
test('round 3: vision requires the image fact and unknown preset keys fail closed', () => {
  const c = planejarCasos({ preset: { vision: false } }).find((c) => c.id === 'visao');
  assert.ok(c.fato);
  assert.equal(c.suportado, true);
  assert.equal(
    classificar({ ok: true, texto: 'OK', resposta: { model: 'a' } }, { modelo: 'a', fato: c.fato })
      .veredito,
    'nao_verificado',
  );
  const { presetPermitido } = require('./lib/matriz.cjs');
  for (const key of ['subagents', 'skills', 'runInBackground', 'describeIntent', 'futureKey'])
    assert.equal(
      presetPermitido({ name: 'a', preset: { endpoint: 'custom', model: 'a' }, [key]: false }),
      false,
    );
});
test('round 3: documentary priority is global and filters leave a next-round inventory', async () => {
  const catalogo = ['gpt-5.6-luna', 'gpt-5.4'].map((name) => ({
    name,
    preset: { endpoint: 'custom', model: 'a', web_search: true },
  }));
  const called = [];
  const options = {
    catalogo,
    modelos: { custom: ['a'] },
    preco: () => ({ prompt: 0.01, completion: 0.01 }),
    permissaoBusca: false,
    descobrir: async () => ({ web: true }),
    executar: async (s, c) => {
      called.push(`${s.name}/${c.id}`);
      return { turno: fixtures[0].turno };
    },
  };
  const r = await executarMatriz({ ...options, casos: 'todos' });
  const firstBase = called.findIndex((c) => c.endsWith('/simples'));
  assert.ok(firstBase > called.findIndex((c) => c === 'gpt-5.4/D01-1'));
  assert.ok(called.includes('gpt-5.6-luna/D01-1'));
  assert.ok(!called.some((c) => c.endsWith('/web')));
  called.length = 0;
  const filtered = await executarMatriz({
    ...options,
    specs: 'gpt-5.6-luna',
    casos: 'documentais',
  });
  assert.ok(called.every((c) => c.startsWith('gpt-5.6-luna/D')));
  assert.ok(
    filtered.proximaRodada.some((c) => c.spec === 'gpt-5.4' && c.motivo === 'fora da seleção'),
  );
  assert.ok(filtered.proximaRodada.some((c) => c.grupo === 'base'));
  assert.match(relatorioMarkdown(r), /Próxima rodada/);
});
test('round 3: token balance ends the run and infrastructure does not cover D01', async () => {
  let n = 0;
  const r = await executarMatriz({
    catalogo: [{ name: 'gpt-5.6-luna', preset: { endpoint: 'custom', model: 'a' } }],
    modelos: { custom: ['a'] },
    preco: () => ({ prompt: 1, completion: 1 }),
    descobrir: async () => ({}),
    executar: async () => {
      n++;
      return { turno: { erro: '{"type":"token_balance"}' } };
    },
  });
  assert.equal(n, 1);
  assert.equal(r.celulas[0].veredito, 'nao_verificado');
  assert.match(r.celulas[0].detalhe, /infra/);
  assert.equal(r.cobertura.invalidas[0].estado, 'nao_coberta');
});
test('round 3: recording captures actual API response shape and redacts project credentials', async () => {
  const captures = [];
  const h = tenantHarness({
    gravarMensagens: async (s, c, body) => captures.push({ spec: s.name, caso: c.id, body }),
  });
  await h.executar({ name: 'a', preset: { endpoint: 'custom', model: 'a' } }, planejarCasos({})[1]);
  assert.equal(captures.length, 1);
  assert.equal(captures[0].body[0].content[0].text, '8356 [redigido] [redigido]');
  assert.doesNotMatch(textoSeguro('proj_secret'), /proj_secret/);
});
test('round 3: E20 is in the default documentary slice', async () => {
  const calls = [];
  const r = await executarMatriz({
    catalogo: [{ name: 'sabiazinho-4', preset: { endpoint: 'custom', model: 'a' } }],
    modelos: { custom: ['a'] },
    preco: () => ({ prompt: 0.01, completion: 0.01 }),
    descobrir: async () => ({}),
    executar: async (_s, c) => {
      calls.push(c);
      return { turno: fixtures[0].turno };
    },
  });
  assert.ok(calls.some((c) => c.origem === 'F02' && c.parametros.useResponsesApi === false));
  assert.equal(r.cobertura.empiricas[19].estado, 'coberta');
  assert.equal(r.celulas.filter((c) => c.origem === 'F02').length, 1);
});
test('production regressions precede all other documentary cases within five dollars', async () => {
  const catalogo = [
    ['gpt-5', 'gpt-5'],
    ['gemini-4-carbon', 'gemini-4-carbon'],
    ['gpt-5.6-luna', 'gpt-5.6-luna'],
    ['deepseek-flash', 'deepseek-flash'],
  ].map(([name, model]) => ({ name, preset: { endpoint: 'custom', model } }));
  const calls = [];
  const r = await executarMatriz({
    catalogo,
    modelos: { custom: catalogo.map((s) => s.preset.model) },
    casos: 'documentais',
    teto: 5,
    permissaoBusca: true,
    descobrir: async () => ({}),
    executar: async (s, c) => {
      calls.push({
        spec: s.name,
        id: c.id,
        origem: c.origem,
        busca: c.parametros.web_search === true,
      });
      return { turno: fixtures[0].turno };
    },
  });
  assert.ok(calls.some((c) => c.spec === 'gpt-5.6-luna' && c.id === 'D01-1'));
  assert.ok(calls.some((c) => c.spec === 'deepseek-flash' && c.id === 'D02-1'));
  const rank = (c) => {
    if (['D01', 'D02'].includes(c.origem)) return 0;
    return c.busca ? 2 : 1;
  };
  assert.deepEqual(calls.map(rank), calls.map(rank).sort());
  assert.ok(r.reservado <= 5);
});
test('oversized cells do not latch the budget or prevent cheaper later cells', () => {
  const t = criarTeto(5);
  assert.equal(t.reservar(4), true);
  assert.equal(t.reservar(2), false);
  assert.equal(t.esgotado, false);
  assert.equal(t.reservar(0.5), true);
  assert.equal(t.gasto, 4.5);
  assert.equal(t.reservar(0.6), false);
  assert.equal(t.reservar(0.5), true);
  assert.equal(t.esgotado, true);
  assert.equal(t.gasto, 5);
});
test('persisted model_not_found without status is a provider refusal', () => {
  assert.equal(classificar({ erro: '{"type":"model_not_found"}' }).veredito, 'recusado_provedor');
});
test('canary Requesty catalog metadata is allowed without enabling tools', () => {
  // Public modelSpec fields from the versioned canary catalog (Requesty Mistral).
  const spec = {
    name: 'extras-requesty-mistral-large-4',
    label: 'Mistral Large 4',
    group: 'Extras (EU)',
    preset: {
      endpoint: 'requesty-extras',
      model: 'mistral/mistral-large-4',
      iconURL: 'assets/mistral.png',
    },
    showIconInMenu: true,
    showIconInHeader: true,
  };
  assert.equal(require('./lib/matriz.cjs').presetPermitido(spec), true);
  assert.equal(require('./lib/matriz.cjs').presetPermitido({ ...spec, skills: [] }), false);
});
test('recordings redact user, conversation, message, path and request identifiers', () => {
  const input = {
    user: '507f1f77bcf86cd799439011',
    conversationId: 'conv-private',
    messageId: 'msg-private',
    parentMessageId: 'parent-private',
    filepath: '/uploads/507f1f77bcf86cd799439011/file.png',
    request_id: 'req-private',
    clientRequestId: 'client-private',
    content: [
      {
        type: 'error',
        error: '{"type":"upstream_model_error","status":400,"request_id":"embedded-private"}',
      },
    ],
  };
  const out = require('./lib/matriz.cjs').redigirCorpo(input);
  assert.doesNotMatch(
    JSON.stringify(out),
    /507f1f77bcf86cd799439011|conv-private|msg-private|parent-private|uploads|req-private|client-private|embedded-private/,
  );
  assert.equal(JSON.parse(out.content[0].error).status, 400);
});
test('runner marks oversized cells as teto and still executes a cheaper later spec', async () => {
  const calls = [];
  const r = await executarMatriz({
    casos: 'base',
    teto: 0.01,
    catalogo: ['expensive', 'cheap'].map((model) => ({
      name: model,
      preset: { endpoint: 'custom', model },
    })),
    modelos: { custom: ['expensive', 'cheap'] },
    preco: (model) => ({ prompt: model === 'expensive' ? 1000 : 0.01, completion: 0.01 }),
    descobrir: async () => ({}),
    executar: async (s) => {
      calls.push(s.name);
      return {};
    },
  });
  assert.ok(calls.length > 0 && calls.every((name) => name === 'cheap'));
  assert.equal(
    r.celulas.find((c) => c.spec === 'expensive' && c.caso === 'preset').detalhe,
    'teto',
  );
  assert.ok(r.reservado > 0 && r.reservado <= 0.01);
});
