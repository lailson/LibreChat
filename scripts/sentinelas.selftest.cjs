#!/usr/bin/env node
/**
 * Prova da passagem "sentinelas" do browser-smoke (scripts/lib/sentinelas.cjs).
 *
 * Sem rede e sem navegador. Três blocos:
 *
 *   - as funções puras: normalização, hash, nome, manifesto, classificação de
 *     falha e os vereditos de turno;
 *   - a PROVISÃO, contra uma API falsa em memória que imita as rotas do app
 *     (agents, files): a segunda execução não cria nem apaga nada, fixture
 *     nova troca o agente, agente de outro autor nunca é tocado;
 *   - o browser-smoke de verdade num processo filho, nos casos que saem antes
 *     de abrir o navegador (manifesto torto, manifesto sem credencial).
 *
 * Os casos "(controle)" provam o outro lado: sem eles, um veredito que reprova
 * tudo passaria nos casos de falha.
 *
 *   node scripts/sentinelas.selftest.cjs
 */

const path = require('path');
const { spawnSync } = require('child_process');
const s = require('./lib/sentinelas.cjs');

let falhas = 0;
let casos = 0;
function caso(nome, cond, detalhe = '') {
  casos++;
  if (cond) {
    console.log(`  ok   ${nome}`);
  } else {
    falhas++;
    console.error(`  FALHA ${nome}${detalhe ? ` — ${detalhe}` : ''}`);
  }
}
const titulo = (t) => console.log(`\n[${t}]`);

// --- puras --------------------------------------------------------------------

titulo('normalização e fato');
caso(
  'maiúsculas, sem acento, pontuação vira espaço',
  s.normalizar('Ação: zebra-QUARTZO!') === 'ACAO ZEBRA QUARTZO',
);
caso(
  'o fato casa com markdown em volta',
  s.contemFato('O código é **ZEBRA-QUARTZO-4172**.', 'ZEBRA-QUARTZO-4172'),
);
caso(
  'o fato casa separado por espaço e em minúsculas',
  s.contemFato('zebra quartzo 4172', 'ZEBRA-QUARTZO-4172'),
);
caso(
  '(controle) número dentro de outro não casa',
  !s.contemFato('ZEBRA-QUARTZO-41720', 'ZEBRA-QUARTZO-4172'),
);
caso('(controle) fato ausente não casa', !s.contemFato('não encontrei', 'ZEBRA-QUARTZO-4172'));

titulo('hash e nome');
caso('hash8 é o prefixo do sha256', s.hash8('abc') === 'ba7816bf');
caso(
  'nome segue zz-sentinela-<cap>-<hash8>',
  s.nomeDoSentinela('file_search', 'ba7816bf') === 'zz-sentinela-file_search-ba7816bf',
);

titulo('fixtures');
const todas = Object.keys(s.CAPACIDADES);
const fixtures = s.carregarFixtures(todas);
for (const cap of todas) {
  const def = s.CAPACIDADES[cap];
  caso(`${cap}: a fixture contém o fato`, s.contemFato(fixtures[cap].conteudo, def.fato));
  caso(`${cap}: o fato não está na pergunta`, !s.contemFato(def.pergunta, def.fato));
  caso(`${cap}: o fato não está nas instruções`, !s.contemFato(s.INSTRUCOES, def.fato));
  caso(
    `${cap}: o nome leva o hash da fixture`,
    fixtures[cap].nome === s.nomeDoSentinela(cap, s.hash8(fixtures[cap].conteudo)),
  );
}
caso(
  'os fatos são diferentes entre capacidades',
  new Set(todas.map((c) => s.CAPACIDADES[c].fato)).size === todas.length,
);
caso(
  'os fatos de uma fixture não aparecem na outra',
  todas.every((a) =>
    todas.every((b) => a === b || !s.contemFato(fixtures[a].conteudo, s.CAPACIDADES[b].fato)),
  ),
);

titulo('manifesto');
const m = (v) => s.lerManifesto(v);
caso('ausente pula', m(undefined).pulada === true);
caso('vazio pula', m('').pulada === true);
caso('só espaço pula', m('  \n').pulada === true);
caso('JSON torto é erro', typeof m('{specs:').erro === 'string');
caso('lista nua é erro', typeof m('["a"]').erro === 'string');
caso(
  'chave desconhecida é erro',
  /capacidade/.test(m('{"specs":["a"],"capacidade":[]}').erro ?? ''),
);
caso('specs vazio é erro', typeof m('{"specs":[]}').erro === 'string');
caso('spec repetida é erro', typeof m('{"specs":["a","a"]}').erro === 'string');
caso('spec com espaço nas pontas é erro', typeof m('{"specs":[" a"]}').erro === 'string');
caso('agente fora de specs é erro', typeof m('{"specs":["a"],"agente":"b"}').erro === 'string');
caso(
  'capacidade fora desta entrega (mcp) é erro',
  /mcp/.test(m('{"specs":["a"],"capacidades":["mcp"]}').erro ?? ''),
);
const padrao = m('{"specs":["a","b"]}').manifesto;
caso('padrão: agente é a primeira spec', padrao?.agente === 'a');
const specsN = (n) => JSON.stringify({ specs: Array.from({ length: n }, (_, i) => `s${i}`) });
caso(`até ${s.MAX_SPECS} specs passa`, m(specsN(s.MAX_SPECS)).manifesto != null);
caso(
  `${s.MAX_SPECS + 1} specs é erro (o orçamento conta com o teto)`,
  typeof m(specsN(s.MAX_SPECS + 1)).erro === 'string',
);
caso('o teto é realista (um por provedor, até 6)', s.MAX_SPECS <= 6);
caso('padrão: todas as capacidades', JSON.stringify(padrao?.capacidades) === JSON.stringify(todas));
const so = m('{"specs":["a","b"],"agente":"b","capacidades":[]}').manifesto;
caso('capacidades [] deixa só os modelos', so?.agente === 'b' && so.capacidades.length === 0);

titulo('classificação de falha');
caso('429 é provedor', s.classificarFalha('Error 429: rate limited') === 'provedor');
caso('503 é provedor', s.classificarFalha('upstream respondeu 503') === 'provedor');
caso(
  'código upstream_model_error é provedor',
  s.classificarFalha('{"type":"upstream_model_error"}') === 'provedor',
);
caso('overloaded é provedor', s.classificarFalha('Overloaded') === 'provedor');
caso('(controle) 400 é produto', s.classificarFalha('400 invalid_request_error') === 'produto');
caso('(controle) vazio é produto', s.classificarFalha(undefined) === 'produto');

titulo('vereditos de turno');
const FATO = s.CAPACIDADES.file_search.fato;
const chamada = (output) => ({ type: 'tool_call', tool_call: { name: 'file_search', output } });
const resp = (...content) => ({ content });
caso(
  'file_search: chamada com o fato e resposta com o fato passa',
  s.vereditoFileSearch(resp(chamada(`trecho ${FATO}`)), `É ${FATO}.`, FATO).ok === true,
);
caso(
  'file_search: sem chamada reprova',
  /não rodou/.test(s.vereditoFileSearch(resp(), FATO, FATO).falha ?? ''),
);
caso(
  'file_search: chamada sem o fato reprova',
  /não achou/.test(s.vereditoFileSearch(resp(chamada('nada')), FATO, FATO).falha ?? ''),
);
caso(
  'file_search: resposta sem o fato reprova',
  /não o cita/.test(s.vereditoFileSearch(resp(chamada(FATO)), 'não sei', FATO).falha ?? ''),
);
caso(
  '(controle) chamada de outra ferramenta não conta',
  /não rodou/.test(
    s.vereditoFileSearch(
      resp({ type: 'tool_call', tool_call: { name: 'web_search', output: FATO } }),
      FATO,
      FATO,
    ).falha ?? '',
  ),
);
caso(
  'contexto: fato na resposta passa',
  s.vereditoContexto('senha lontra carmim 8356', 'LONTRA-CARMIM-8356').ok === true,
);
caso(
  'contexto: sem o fato reprova',
  typeof s.vereditoContexto('não sei', 'LONTRA-CARMIM-8356').falha === 'string',
);
caso('modelo: o esperado respondeu', s.conferirModelo({ model: 'x' }, 'x') === null);
caso('modelo: outro respondeu reprova', /'y'/.test(s.conferirModelo({ model: 'y' }, 'x') ?? ''));
caso(
  'modelo: sem model salvo reprova (sem prova de quem respondeu)',
  /sem model/.test(s.conferirModelo({}, 'x') ?? ''),
);
caso(
  'modelo: sem esperado reprova',
  typeof s.conferirModelo({ model: 'x' }, undefined) === 'string',
);

// --- provisão contra a API falsa ----------------------------------------------

const EU = 'u-smoke';
const OUTRO = 'u-cliente';
const AGENTE = { provider: 'OpenRouter', model: 'barato-1', endpointType: 'custom' };

/** As rotas que a provisão usa, com o comportamento do app que importa aqui:
 *  o create devolve 201 com id, o upload prende o arquivo ao agente no
 *  tool_resource pedido, a listagem pagina. `quebra` força status por rota. */
function apiFalsa({
  agentes = [],
  quebra = {},
  modelSpecs = null,
  semIndice = false,
  ativos = () => [],
  mensagens = () => null,
} = {}) {
  const banco = { agentes: agentes.map((a) => ({ ...a })), arquivos: [], criados: [], abortos: [] };
  const chamadas = [];
  let seq = 0;
  const res = (status, corpo, tipo = 'application/json') => ({
    status,
    tipo,
    corpo: JSON.stringify(corpo),
  });
  const api = async (metodo, caminho, opcoes = {}) => {
    chamadas.push(`${metodo} ${caminho.split('?')[0]}`);
    const chave = `${metodo} ${caminho.split('?')[0].replace(/agent_[\w-]+/, ':id')}`;
    if (quebra[chave]) {
      return res(quebra[chave], { error: 'quebrado' });
    }
    const url = new URL(caminho, 'http://x');
    if (url.pathname === '/api/agents/chat/active') {
      return res(200, { activeJobIds: ativos() });
    }
    if (url.pathname === '/api/agents/chat/abort') {
      banco.abortos.push(opcoes.json.conversationId);
      return res(200, {});
    }
    const cid = url.pathname.match(/^\/api\/messages\/(.+)$/)?.[1];
    if (cid) {
      const lista = mensagens(cid);
      return lista ? res(200, lista) : res(404, {});
    }
    if (metodo === 'DELETE' && url.pathname === '/api/convos') {
      return res(201, { deletedCount: 1 });
    }
    const id = url.pathname.match(/^\/api\/agents\/([^/]+)/)?.[1];
    const ag = id ? banco.agentes.find((a) => a.id === id) : null;
    if (metodo === 'GET' && url.pathname === '/api/user') {
      return res(200, { id: EU });
    }
    if (metodo === 'GET' && url.pathname === '/api/config') {
      return res(200, { modelSpecs });
    }
    if (metodo === 'GET' && url.pathname === '/api/endpoints') {
      return res(200, { OpenRouter: { type: 'custom' } });
    }
    if (metodo === 'GET' && url.pathname === '/api/agents') {
      const busca = url.searchParams.get('search');
      const lista = banco.agentes.filter((a) => a.name.includes(busca));
      const ini = Number(url.searchParams.get('cursor') ?? 0);
      const pagina = lista.slice(ini, ini + 2); // páginas de 2 para exercitar o cursor
      const mais = ini + 2 < lista.length;
      return res(200, { data: pagina, has_more: mais, after: mais ? String(ini + 2) : null });
    }
    if (metodo === 'GET' && url.pathname.endsWith('/expanded')) {
      return ag ? res(200, ag) : res(404, { error: 'não existe' });
    }
    if (metodo === 'POST' && url.pathname === '/api/agents') {
      banco.criados.push({ ...opcoes.json });
      const novo = {
        ...opcoes.json,
        id: `agent_${++seq}`,
        author: EU,
        updatedAt: `2026-10-20T00:00:${String(seq).padStart(2, '0')}Z`,
        tool_resources: {},
      };
      banco.agentes.push(novo);
      return res(201, novo);
    }
    if (metodo === 'PATCH' && ag) {
      Object.assign(ag, opcoes.json);
      return res(200, ag);
    }
    if (metodo === 'DELETE' && id) {
      banco.agentes = banco.agentes.filter((a) => a.id !== id);
      return ag ? res(200, { ok: true }) : res(404, {});
    }
    if (metodo === 'POST' && url.pathname === '/api/files') {
      const { depois, arquivo } = opcoes.multipart;
      const dono = banco.agentes.find((a) => a.id === depois.agent_id);
      const tr = depois.tool_resource;
      dono.tool_resources[tr] = {
        file_ids: [...(dono.tool_resources[tr]?.file_ids ?? []), depois.file_id],
      };
      const reg = {
        file_id: depois.file_id,
        filepath: `/f/${depois.file_id}`,
        embedded: tr === 'file_search' && !semIndice,
        text: arquivo.conteudo,
      };
      banco.arquivos.push(reg);
      return res(200, reg);
    }
    if (metodo === 'GET' && url.pathname === '/api/files') {
      return res(200, banco.arquivos);
    }
    if (metodo === 'DELETE' && url.pathname === '/api/files') {
      const ids = new Set(opcoes.json.files.map((f) => f.file_id));
      banco.arquivos = banco.arquivos.filter((f) => !ids.has(f.file_id));
      return res(200, {});
    }
    return res(599, { error: `rota não prevista: ${metodo} ${caminho}` });
  };
  return { api, banco, chamadas };
}

const escreve = (chamadas) => chamadas.filter((c) => !c.startsWith('GET'));
const prov = (api, extra = {}) =>
  s.provisionar({ api, userId: EU, capacidades: todas, fixtures, agente: AGENTE, ...extra });

async function provasDeProvisao() {
  titulo('provisão: do zero, e de novo');
  const f = apiFalsa();
  const r1 = await prov(f.api);
  caso('primeira execução sem falhas', r1.falhas.length === 0, JSON.stringify(r1.falhas));
  caso('cria um agente por capacidade', f.banco.agentes.length === todas.length);
  caso(
    'todos marcados como criados',
    todas.every((c) => r1.agentes[c]?.criado === true),
  );
  const fs = f.banco.agentes.find((a) => a.name === fixtures.file_search.nome);
  caso('nome com o hash da fixture', fs != null);
  caso(
    'descrição diz que é teste',
    fs?.description === 'teste automático Capybara Labs — não usar',
  );
  caso(
    'sem categoria nem promoção escolhidas',
    fs != null && !('category' in fs) && !('is_promoted' in fs),
  );
  caso(
    'nasce com a marca de provisão',
    f.banco.criados.every((c) => c.description === s.DESCRICAO_PROVISORIA),
  );
  caso('e a perde depois do arquivo conferido', fs?.description === s.DESCRICAO);
  caso('file_search tem a ferramenta', JSON.stringify(fs?.tools) === '["file_search"]');
  caso(
    'provider/model do manifesto',
    fs?.provider === AGENTE.provider && fs?.model === AGENTE.model,
  );
  caso('a fixture ficou no tool_resource', fs?.tool_resources.file_search.file_ids.length === 1);
  const ctx = f.banco.agentes.find((a) => a.name === fixtures.contexto.nome);
  caso(
    'contexto vai para tool_resources.context',
    ctx?.tool_resources.context?.file_ids.length === 1,
  );

  const antes = f.chamadas.length;
  const r2 = await prov(f.api);
  const depois = f.chamadas.slice(antes);
  caso('segunda execução sem falhas', r2.falhas.length === 0);
  caso(
    'segunda execução não escreve nada (idempotente)',
    escreve(depois).length === 0,
    escreve(depois).join(', '),
  );
  caso(
    'segunda execução reaproveita',
    todas.every((c) => r2.agentes[c]?.criado === false),
  );
  caso('a contagem de zz-sentinela não muda', f.banco.agentes.length === todas.length);

  titulo('provisão: fixture nova troca o agente');
  const g = apiFalsa();
  const velha = {
    ...fixtures,
    file_search: {
      ...fixtures.file_search,
      conteudo: 'velho ZEBRA-QUARTZO-4172',
      nome: s.nomeDoSentinela('file_search', '00000000'),
    },
  };
  await prov(g.api, { fixtures: velha });
  const idVelho = g.banco.agentes.find((a) => a.name.endsWith('-00000000')).id;
  const r3 = await prov(g.api);
  caso('troca sem falhas', r3.falhas.length === 0, JSON.stringify(r3.falhas));
  caso('o antigo foi apagado', !g.banco.agentes.some((a) => a.id === idVelho));
  caso(
    'o novo existe',
    g.banco.agentes.some((a) => a.name === fixtures.file_search.nome),
  );
  caso(
    'o arquivo do antigo foi apagado',
    g.banco.arquivos.length === todas.length,
    `${g.banco.arquivos.length} arquivos`,
  );
  caso('o de contexto ficou', r3.agentes.contexto?.criado === false);

  const gf = apiFalsa();
  await prov(gf.api, { fixtures: velha, capacidades: ['file_search'] });
  // Id próprio: as duas APIs falsas numeram a partir de agent_1.
  const idVelhoF = 'agent_velho';
  // O substituto não fica pronto: o upload falha.
  const quebrado = apiFalsa({
    agentes: [{ ...gf.banco.agentes[0], id: idVelhoF }],
    quebra: { 'POST /api/files': 500 },
  });
  const r3b = await prov(quebrado.api, { capacidades: ['file_search'] });
  caso('substituto que falha é falha', r3b.falhas.length === 1, JSON.stringify(r3b.falhas));
  caso(
    'e o antigo NÃO é apagado sem substituto',
    quebrado.banco.agentes.some((a) => a.id === idVelhoF),
  );
  caso(
    'e isso é avisado',
    r3b.avisos.some((a) => /mantido/.test(a)),
  );

  titulo('provisão: agente de outro autor');
  const alheio = {
    id: 'agent_alheio',
    name: fixtures.file_search.nome,
    author: OUTRO,
    updatedAt: '2026-10-21T00:00:00Z',
    tool_resources: { file_search: { file_ids: ['x'] } },
  };
  const alheioVelho = {
    ...alheio,
    id: 'agent_alheio2',
    name: s.nomeDoSentinela('file_search', 'ffffffff'),
  };
  const h = apiFalsa({ agentes: [alheio, alheioVelho] });
  const r4 = await prov(h.api);
  caso(
    'não reaproveita o de outro autor',
    r4.agentes.file_search?.id !== 'agent_alheio' && r4.agentes.file_search?.criado === true,
  );
  caso(
    'não apaga o de outro autor',
    h.banco.agentes.some((a) => a.id === 'agent_alheio') &&
      h.banco.agentes.some((a) => a.id === 'agent_alheio2'),
  );

  titulo('provisão: duplicado, sem arquivo, deriva');
  const base = {
    author: EU,
    description: s.DESCRICAO,
    instructions: s.INSTRUCOES,
    provider: AGENTE.provider,
    model: AGENTE.model,
  };
  const dupNovo = {
    ...base,
    id: 'agent_dupB',
    name: fixtures.file_search.nome,
    tools: ['file_search'],
    updatedAt: '2026-10-20T10:00:00Z',
    tool_resources: { file_search: { file_ids: ['b'] } },
  };
  const dupVelho = { ...dupNovo, id: 'agent_dupA', updatedAt: '2026-10-19T10:00:00Z' };
  const semArquivo = {
    ...base,
    id: 'agent_vazio',
    name: fixtures.contexto.nome,
    tools: [],
    updatedAt: '2026-10-20T10:00:00Z',
    tool_resources: {},
  };
  const k = apiFalsa({ agentes: [dupVelho, dupNovo, semArquivo] });
  const r5 = await prov(k.api);
  caso('duplicado: fica o mais recente', r5.agentes.file_search?.id === 'agent_dupB');
  caso('duplicado: o outro sai', !k.banco.agentes.some((a) => a.id === 'agent_dupA'));
  caso(
    'pronto que perdeu os arquivos: FALHA de produto',
    r5.falhas.some((x) => x.cap === 'contexto' && /perdeu os arquivos/.test(x.msg)),
    JSON.stringify(r5.falhas),
  );
  caso('e NÃO é recriado', !k.chamadas.includes('POST /api/agents'));
  caso(
    'e a evidência fica',
    k.banco.agentes.some((a) => a.id === 'agent_vazio'),
  );
  const interrompido = apiFalsa({
    agentes: [{ ...semArquivo, description: s.DESCRICAO_PROVISORIA }],
  });
  const r5b = await prov(interrompido.api, { capacidades: ['contexto'] });
  caso(
    '(controle) sem arquivo COM a marca de provisão: recriado',
    r5b.falhas.length === 0 &&
      r5b.agentes.contexto?.criado === true &&
      !interrompido.banco.agentes.some((a) => a.id === 'agent_vazio'),
    JSON.stringify(r5b),
  );
  caso(
    'e avisado',
    r5b.avisos.some((a) => /interrompida/.test(a)),
  );

  const d = apiFalsa({ agentes: [{ ...dupNovo, model: 'caro-9' }] });
  const r6 = await prov(d.api, { capacidades: ['file_search'] });
  caso(
    'deriva de modelo vira PATCH',
    d.chamadas.includes('PATCH /api/agents/agent_dupB') &&
      d.banco.agentes[0].model === AGENTE.model,
  );
  caso(
    'deriva avisada, sem falha',
    r6.falhas.length === 0 && r6.avisos.some((a) => /derivou/.test(a)),
  );
  const extra = apiFalsa({ agentes: [{ ...dupNovo, tools: ['file_search', 'context'] }] });
  await prov(extra.api, { capacidades: ['file_search'] });
  caso(
    '(controle) ferramenta a mais não é deriva',
    !extra.chamadas.some((c) => c.startsWith('PATCH')),
  );

  titulo('provisão: falhas');
  const u = apiFalsa({ quebra: { 'POST /api/files': 500 } });
  const r7 = await prov(u.api);
  caso(
    'upload 500 vira falha por capacidade',
    r7.falhas.length === todas.length && /upload/.test(r7.falhas[0]?.msg ?? ''),
  );
  caso('upload 500 apaga o agente recém-criado', u.banco.agentes.length === 0);
  const ni = apiFalsa({ semIndice: true });
  const r7b = await prov(ni.api, { capacidades: ['file_search'] });
  caso('fixture não indexada é falha', /não foi indexada/.test(r7b.falhas[0]?.msg ?? ''));
  caso('rollback apaga o agente', ni.banco.agentes.length === 0);
  caso(
    'rollback apaga o arquivo da fixture',
    ni.banco.arquivos.length === 0,
    `${ni.banco.arquivos.length}`,
  );
  const nd = apiFalsa({ semIndice: true, quebra: { 'DELETE /api/files': 500 } });
  const r7c = await prov(nd.api, { capacidades: ['file_search'] });
  caso(
    'rollback que não apaga o arquivo vira aviso visível',
    r7c.avisos.some((a) => /rollback: DELETE do arquivo .* respondeu 500/.test(a)),
    JSON.stringify(r7c.avisos),
  );
  const c = apiFalsa({ quebra: { 'POST /api/agents': 403 } });
  const r8 = await prov(c.api);
  caso(
    'create 403 vira falha legível',
    /POST \/api\/agents respondeu 403/.test(r8.falhas[0]?.msg ?? ''),
  );
  const l = apiFalsa({ quebra: { 'GET /api/agents': 401 } });
  let lancou = null;
  await prov(l.api).catch((e) => (lancou = e.message));
  caso(
    'listagem 401 lança (sem saber o que existe, não cria)',
    /GET \/api\/agents respondeu 401/.test(lancou ?? ''),
  );
  caso('(controle) listagem 401 não criou nada', !l.chamadas.some((x) => x.startsWith('POST')));
}

// --- o executor, no que ele decide ANTES de perguntar --------------------------

/** Página que registra para onde foi mandada e não abre nada: toda pergunta
 *  vira a falha "a UI não levou…", e a prova olha QUAIS perguntas saíram. */
function paginaFalsa() {
  const idas = [];
  return {
    idas,
    goto: async (url) => {
      idas.push(url);
      throw new Error('sem navegador na prova');
    },
  };
}

const SPEC = (name, endpoint = 'OpenRouter', model = `${name}-modelo`) => ({
  name,
  preset: { endpoint, model },
});

async function provasDoExecutor() {
  const roda = async (modelSpecs, manifesto) => {
    const f = apiFalsa({ modelSpecs });
    const page = paginaFalsa();
    const r = await s.executarSentinelas({
      page,
      api: f.api,
      urlAlvo: 'https://alvo',
      manifesto,
      timeoutMs: 10,
    });
    return { r, f, page };
  };
  const todasCaps = { capacidades: todas };

  titulo('executor: enforce');
  const e = await roda(
    { enforce: true, list: [SPEC('barato')] },
    { specs: ['barato'], agente: 'barato', ...todasCaps },
  );
  caso(
    'enforce=true com capacidades é erro de manifesto',
    e.r.erros.some((x) => /enforce=true/.test(x)),
    JSON.stringify(e.r.erros),
  );
  caso('e nenhum agente é criado', !e.f.chamadas.some((c) => c === 'POST /api/agents'));
  caso('e nenhum agente recebe pergunta', !e.page.idas.some((u) => u.includes('agent_id=')));
  caso(
    '(controle) os modelos ainda são perguntados',
    e.page.idas.some((u) => u.includes('spec=barato')),
  );

  titulo('executor: catálogo');
  const c = await roda(
    { list: [SPEC('barato')] },
    { specs: ['barato', 'sumiu'], agente: 'barato', capacidades: [] },
  );
  caso(
    'spec fora do catálogo é erro de produto',
    c.r.erros.some((x) => /modelo sumiu \[produto\]: a spec não está no catálogo/.test(x)),
    JSON.stringify(c.r.erros),
  );
  caso(
    'e não é perguntada (o padrão responderia no lugar dela)',
    !c.page.idas.some((u) => u.includes('spec=sumiu')),
  );
  caso(
    '(controle) a do catálogo é perguntada',
    c.page.idas.some((u) => u.includes('spec=barato')),
  );
  const semSpecs = await roda({}, { specs: ['barato'], agente: 'barato', capacidades: [] });
  caso(
    'alvo sem modelSpecs é erro, sem pergunta',
    semSpecs.r.erros.some((x) => /não expõe modelSpecs/.test(x)) && semSpecs.page.idas.length === 0,
  );
  const deAgente = await roda(
    { list: [SPEC('roteador', 'agents')] },
    { specs: ['roteador'], agente: 'roteador', ...todasCaps },
  );
  caso(
    'spec de agente não move sentinela',
    deAgente.r.erros.some((x) => /não serve para mover/.test(x)) &&
      !deAgente.f.chamadas.includes('POST /api/agents'),
  );
}

// --- o executor perguntando: série, tela, quem respondeu, orçamento -----------

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Página que "funciona": navega, digita e, no clique de enviar, leva a rota a
 *  /c/<uuid> (um por envio). `tela` é o innerText. As esperas são de verdade,
 *  mas curtas, para os relógios da lib andarem. */
function paginaViva({ tela = () => '' } = {}) {
  let url = 'https://alvo/';
  const p = {
    idas: [],
    envios: [],
    url: () => url,
    goto: async (u) => {
      p.idas.push(u);
      url = u;
    },
    waitForSelector: async () => null,
    waitForFunction: async () => null,
    waitForTimeout: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
    fill: async () => null,
    click: async () => {
      p.envios.push(new URL(url).search);
      url = `https://alvo/c/${uuid(p.envios.length)}`;
    },
    evaluate: async () => tela(),
  };
  return p;
}

/** Turno salvo e fechado, respondido por `model`. */
const turnoFechado = (model, texto = 'OK') => [
  { messageId: 'u', isCreatedByUser: true, text: 'pergunta' },
  { messageId: 'a', parentMessageId: 'u', isCreatedByUser: false, model, text: texto },
];
const turnoAberto = () => [{ messageId: 'u', isCreatedByUser: true, text: 'pergunta' }];

async function provasDoTurno() {
  const PRAZOS = { ocioso: 40, turno: 150, orcamento: 10 * 60 * 1000 };
  const catalogo = { list: [SPEC('a'), SPEC('b')] };
  const soModelos = { specs: ['a', 'b'], capacidades: [] };
  const roda = async ({ api, page, manifesto = soModelos, prazos = PRAZOS }) => {
    const ini = Date.now();
    const r = await s.executarSentinelas({
      page,
      api,
      urlAlvo: 'https://alvo',
      manifesto: { agente: manifesto.specs[0], ...manifesto },
      timeoutMs: 10,
      prazos,
    });
    return { ...r, ms: Date.now() - ini };
  };
  /** Qual spec cada conversa recebeu: a ordem dos envios. */
  const specDoEnvio = (page, cid) =>
    new URLSearchParams(page.envios[Number(cid.slice(-12)) - 1] ?? '').get('spec');

  titulo('turno: série');
  {
    // `a` nunca fecha e o servidor segue gerando mesmo depois da parada.
    const page = paginaViva();
    let gerando = false;
    const f = apiFalsa({
      modelSpecs: catalogo,
      ativos: () => (gerando ? [uuid(1)] : []),
      mensagens: (cid) => {
        gerando = specDoEnvio(page, cid) === 'a';
        return gerando ? turnoAberto() : turnoFechado('b-modelo');
      },
    });
    const r = await roda({ api: f.api, page });
    caso(
      'turno que não fecha pede a parada',
      f.banco.abortos.includes(uuid(1)),
      JSON.stringify(f.banco.abortos),
    );
    caso(
      'geração que não para encerra a passagem',
      r.erros.some((x) => /modelo a .*geração ainda em andamento/.test(x)),
      JSON.stringify(r.erros),
    );
    caso('e a próxima pergunta NÃO sai', page.envios.length === 1, JSON.stringify(page.envios));
    caso(
      'e isso é dito',
      r.erros.some((x) => /modelo b: não perguntado — a passagem foi encerrada/.test(x)),
    );
  }
  {
    // (controle) `a` não fecha, mas a parada funciona: segue para `b`.
    const page = paginaViva();
    let gerando = false;
    const f = apiFalsa({
      modelSpecs: catalogo,
      ativos: () => (gerando && f.banco.abortos.length === 0 ? [uuid(1)] : []),
      mensagens: (cid) => {
        gerando = specDoEnvio(page, cid) === 'a';
        return gerando ? turnoAberto() : turnoFechado('b-modelo');
      },
    });
    const r = await roda({ api: f.api, page });
    caso(
      '(controle) parada confirmada: a próxima sai',
      page.envios.length === 2,
      JSON.stringify(r.erros),
    );
    caso('(controle) e ela é conferida', r.conferidos.includes('modelo b'), JSON.stringify(r));
  }
  {
    // Algo já gera ANTES da primeira pergunta (a passagem 4 que estourou) e não para.
    const page = paginaViva();
    const f = apiFalsa({ modelSpecs: catalogo, ativos: () => ['sobra-da-passagem-4'] });
    const r = await roda({ api: f.api, page });
    caso('conta ocupada antes de perguntar: nada é enviado', page.envios.length === 0);
    caso('e a parada foi pedida', f.banco.abortos.includes('sobra-da-passagem-4'));
    caso(
      'e é vermelho',
      r.erros.some((x) => /geração ainda em andamento/.test(x)),
    );
  }
  {
    // Servidor que não diz o que está ativo: sem prova de ociosidade, não envia.
    const page = paginaViva();
    const f = apiFalsa({ modelSpecs: catalogo, quebra: { 'GET /api/agents/chat/active': 404 } });
    const r = await roda({ api: f.api, page });
    caso('ociosidade sem prova: nada é enviado', page.envios.length === 0);
    caso(
      'e é dito',
      r.erros.some((x) => /não deu para confirmar/.test(x)),
      JSON.stringify(r.erros),
    );
  }

  titulo('turno: assinatura de erro na tela');
  {
    const page = paginaViva({
      tela: () => 'An error occurred while processing the request: 429 Too Many Requests',
    });
    const f = apiFalsa({ modelSpecs: catalogo, mensagens: () => turnoAberto() });
    const r = await roda({ api: f.api, page, prazos: { ...PRAZOS, turno: 3000 } });
    caso('falha cedo, sem esperar o prazo', r.ms < 1500, `${r.ms}ms`);
    caso(
      'com o rótulo certo',
      r.erros.some((x) => /modelo a \[provedor\]: o turno virou erro de request/.test(x)),
      JSON.stringify(r.erros),
    );
  }

  titulo('turno: quem respondeu');
  {
    const page = paginaViva();
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a'), { name: 'b', preset: { endpoint: 'OpenRouter' } }] },
      mensagens: () => turnoFechado(undefined),
    });
    const r = await roda({ api: f.api, page });
    caso(
      'spec sem preset.model é erro de manifesto',
      r.erros.some((x) => /spec 'b' .*não tem endpoint\/model/.test(x)),
      JSON.stringify(r.erros),
    );
    caso('e não é perguntada', !page.envios.some((q) => q.includes('spec=b')));
    caso(
      'resposta salva sem model reprova',
      r.erros.some((x) => /modelo a .*sem model/.test(x)) && !r.conferidos.length,
    );
  }
  {
    const page = paginaViva();
    const f = apiFalsa({
      modelSpecs: catalogo,
      mensagens: (cid) => turnoFechado(`${specDoEnvio(page, cid)}-modelo`),
    });
    const r = await roda({ api: f.api, page });
    caso(
      '(controle) cada spec respondida pelo seu modelo passa',
      r.erros.length === 0 && r.conferidos.length === 2,
      JSON.stringify(r),
    );
  }

  titulo('turno: orçamento');
  {
    const page = paginaViva();
    const f = apiFalsa({ modelSpecs: catalogo, mensagens: () => turnoFechado('a-modelo') });
    const r = await roda({ api: f.api, page, prazos: { ...PRAZOS, orcamento: 1000 } });
    caso('pergunta que não cabe no orçamento não sai', page.envios.length === 0);
    caso(
      'e é vermelho',
      r.erros.some((x) => /orçamento/.test(x)),
      JSON.stringify(r.erros),
    );
    const pior =
      s.custoDaPergunta(s.CAPACIDADES.file_search.prazoMs, 45000) +
      s.custoDaPergunta(s.CAPACIDADES.contexto.prazoMs, 45000);
    caso(
      'o orçamento cobre ao menos uma rodada das capacidades no pior caso',
      pior <= s.ORCAMENTO_MS,
      `${pior}ms`,
    );
  }
}

// --- o smoke de verdade, nos casos que saem antes do navegador ----------------

function smoke(env) {
  return spawnSync(
    process.execPath,
    [path.join(__dirname, 'browser-smoke.cjs'), 'https://app.labschat.ai'],
    {
      env: { PATH: process.env.PATH, ...env },
      encoding: 'utf8',
      timeout: 20000,
    },
  );
}

function provasDeSaida() {
  titulo('browser-smoke: manifesto antes do navegador');
  const torto = smoke({ SMOKE_USER: 'u', SMOKE_PASS: 'p', SMOKE_SENTINELAS: '{specs:' });
  caso('manifesto torto sai 2', torto.status === 2, `status ${torto.status}`);
  caso('e diz por quê', /SMOKE_SENTINELAS não é JSON/.test(torto.stderr));
  const semCred = smoke({ SMOKE_SENTINELAS: '{"specs":["a"]}' });
  caso('manifesto sem credencial sai 2', semCred.status === 2, `status ${semCred.status}`);
  caso('e diz por quê', /sem SMOKE_USER\/SMOKE_PASS/.test(semCred.stderr));
}

(async () => {
  await provasDeProvisao();
  await provasDoExecutor();
  await provasDoTurno();
  provasDeSaida();
  if (falhas > 0) {
    console.error(`\nsentinelas.selftest: ${falhas} de ${casos} provas FALHARAM`);
    process.exitCode = 1;
    return;
  }
  console.log(`\nsentinelas.selftest: todas as ${casos} provas passaram`);
})().catch((e) => {
  console.error(`sentinelas.selftest: erro de execução — ${e.stack}`);
  process.exitCode = 2;
});
