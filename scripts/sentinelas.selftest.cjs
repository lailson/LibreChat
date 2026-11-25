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
const fs = require('fs');
const { spawnSync } = require('child_process');
const s = require('./lib/sentinelas.cjs');
const {
  sondarAte,
  criarApi,
  capturarAuth,
  esperarTurno,
  turnoComVez,
  entrar,
  CABECALHO_PROPRIO,
} = require('./lib/smoke.cjs');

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
/** O erro de provedor como o app o salva: fallback e o JSON tipado. */
const UPSTREAM = (status) =>
  `The model provider could not complete this request.\n{"type":"upstream_model_error","status":${status}}`;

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
caso('o teto é pequeno (um por provedor, até 3)', s.MAX_SPECS <= 3);
caso('padrão: todas as capacidades', JSON.stringify(padrao?.capacidades) === JSON.stringify(todas));
const so = m('{"specs":["a","b"],"agente":"b","capacidades":[]}').manifesto;
caso('capacidades [] deixa só os modelos', so?.agente === 'b' && so.capacidades.length === 0);

titulo('classificação de falha');
const cf = s.classificarFalha;
caso('upstream_model_error 429 (o provedor limitou) é provedor', cf(UPSTREAM(429)) === 'provedor');
caso('upstream_model_error 503 (o provedor caiu) é provedor', cf(UPSTREAM(503)) === 'provedor');
caso('model_rate_limit é provedor', cf('{"type":"model_rate_limit"}') === 'provedor');
caso(
  'stream que o provedor fechou é provedor',
  cf('{"type":"model_stream_closed"}') === 'provedor',
);
caso(
  '500 do rag_api é produto',
  cf('Error processing file_search: {"status":500,"message":"rag_api"}') === 'produto',
);
caso('"internal server error" solto é produto', cf('Internal Server Error') === 'produto');
caso('"status 500" solto é produto', cf('upstream: status code 500') === 'produto');
caso(
  'bad gateway / ECONNRESET soltos são produto',
  cf('502 Bad Gateway') === 'produto' && cf('read ECONNRESET') === 'produto',
);
caso(
  '429 sem tipo (pode ser o limitador do app) é produto',
  cf('{"status":429}') === 'produto' && cf('429 Too Many Requests') === 'produto',
);
caso('(controle) vazio é produto', cf(undefined) === 'produto');

titulo('erro depois de tokens: o rótulo sai do erro estruturado');
{
  const { vereditoDaResposta } = require('./lib/smoke.cjs');
  const msgs = [
    { messageId: 'u', isCreatedByUser: true, text: 'q' },
    {
      messageId: 'r',
      parentMessageId: 'u',
      isCreatedByUser: false,
      content: [
        { type: 'text', text: 'Começo da resposta, até o stream parar' },
        { type: 'error', error: '{"type":"model_stream_stalled"}' },
      ],
    },
  ];
  const v = vereditoDaResposta(msgs, msgs[0]);
  caso(
    'texto parcial + parte error: o detalhe é o erro',
    v.erro === '{"type":"model_stream_stalled"}',
    JSON.stringify(v),
  );
  caso(
    'e model_stream_stalled depois de tokens é [provedor]',
    s.classificarFalha(v.erro) === 'provedor',
  );
  const so = vereditoDaResposta(
    [msgs[0], { ...msgs[1], content: [{ type: 'text', text: 'Falha X' }], error: true }],
    msgs[0],
  );
  caso(
    '(controle) error:true sem parte estruturada usa o texto',
    so.erro === 'Falha X',
    JSON.stringify(so),
  );
}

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
const ORFAO = '99999999-0000-4000-8000-000000000001';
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
  arquivos = [],
  demora = null,
  conversas = [],
} = {}) {
  const banco = {
    agentes: agentes.map((a) => ({ ...a })),
    arquivos: arquivos.map((a) => ({ ...a })),
    criados: [],
    abortos: [],
    conversas: conversas.map((c) => ({ ...c })),
    apagadas: [],
    renomeadas: [],
    uploads: [],
  };
  const chamadas = [];
  let seq = 0;
  const res = (status, corpo, tipo = 'application/json') => ({
    status,
    tipo,
    corpo: JSON.stringify(corpo),
  });
  const api = async (metodo, caminho, opcoes = {}) => {
    chamadas.push(`${metodo} ${caminho.split('?')[0]}`);
    // `demora(rota, opcoes)`: quanto a rota leva, para a prova do teto.
    const ms = demora?.(`${metodo} ${caminho.split('?')[0]}`, opcoes) ?? 0;
    if (ms > 0) {
      await new Promise((r) => setTimeout(r, ms));
    }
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
      const cid = opcoes.json.arg.conversationId;
      banco.apagadas.push(cid);
      banco.conversas = banco.conversas.filter((c) => c.conversationId !== cid);
      return res(201, { deletedCount: 1 });
    }
    if (metodo === 'GET' && url.pathname === '/api/convos') {
      return res(200, { conversations: banco.conversas, nextCursor: null });
    }
    if (metodo === 'POST' && url.pathname === '/api/convos/update') {
      banco.renomeadas.push(opcoes.json.arg);
      return res(200, {});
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
      const { antes, depois, arquivo } = opcoes.multipart;
      banco.uploads.push({ ...antes, ...depois });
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
    f.banco.criados.every((c) =>
      /^teste automático Capybara Labs — não usar \(provisão em andamento: [0-9a-f-]{36}\)$/.test(
        c.description,
      ),
    ),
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
  // Provisão que parou entre o upload e o vínculo: o arquivo existe, órfão.
  const interrompido = apiFalsa({
    agentes: [{ ...semArquivo, description: s.descricaoProvisoria(ORFAO) }],
    arquivos: [{ file_id: 'servidor-1', temp_file_id: ORFAO, filepath: '/f/orfao' }],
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
    r5b.avisos.some((a) => /provisão não conferida/.test(a)),
  );
  caso(
    'e a fixture órfã (pelo id da marca) é apagada',
    !interrompido.banco.arquivos.some((f) => f.temp_file_id === ORFAO),
    JSON.stringify(interrompido.banco.arquivos),
  );

  titulo('provisão: marca de provisão nunca é adotada');
  // Arquivo vinculado, mas a indexação nunca foi conferida (a provisão parou
  // antes de tirar a marca): adotar faria um vermelho permanente.
  const marcadoComArquivo = {
    ...dupNovo,
    id: 'agent_marcado',
    description: s.descricaoProvisoria(ORFAO),
    tool_resources: { file_search: { file_ids: ['vinculado-1'] } },
  };
  const mc = apiFalsa({
    agentes: [marcadoComArquivo],
    arquivos: [{ file_id: 'vinculado-1', filepath: '/f/v1' }],
  });
  const r5c = await prov(mc.api, { capacidades: ['file_search'] });
  caso('marcado COM arquivo não é adotado', r5c.agentes.file_search?.id !== 'agent_marcado');
  caso('é apagado', !mc.banco.agentes.some((a) => a.id === 'agent_marcado'));
  caso(
    'com o arquivo dele',
    !mc.banco.arquivos.some((f) => f.file_id === 'vinculado-1'),
    JSON.stringify(mc.banco.arquivos),
  );
  caso('e a capacidade é recriada', r5c.agentes.file_search?.criado === true, JSON.stringify(r5c));

  titulo('provisão: entre duplicados, o completo vence o mais novo');
  const completoVelho = { ...dupNovo, id: 'agent_completo', updatedAt: '2026-10-01T00:00:00Z' };
  const marcadoNovo = {
    ...dupNovo,
    id: 'agent_marcado_novo',
    updatedAt: '2026-10-25T00:00:00Z',
    description: s.descricaoProvisoria(ORFAO),
  };
  const vazioNovo = {
    ...dupNovo,
    id: 'agent_vazio_novo',
    updatedAt: '2026-10-24T00:00:00Z',
    tool_resources: {},
  };
  const dp = apiFalsa({ agentes: [marcadoNovo, vazioNovo, completoVelho] });
  const r5d = await prov(dp.api, { capacidades: ['file_search'] });
  caso(
    'adota o completo, não o mais novo',
    r5d.agentes.file_search?.id === 'agent_completo',
    JSON.stringify(r5d),
  );
  caso('sem falha', r5d.falhas.length === 0, JSON.stringify(r5d.falhas));
  caso(
    'e os outros saem',
    dp.banco.agentes.map((a) => a.id).join() === 'agent_completo',
    dp.banco.agentes.map((a) => a.id).join(),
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

  titulo('provisão: DELETE do agente que falha não apaga os arquivos');
  {
    const velhoComArquivo = {
      id: 'agent_velho2',
      name: s.nomeDoSentinela('file_search', '11111111'),
      author: EU,
      description: s.DESCRICAO,
      updatedAt: '2026-10-01T00:00:00Z',
      tool_resources: { file_search: { file_ids: ['arq-velho'] } },
    };
    const q = apiFalsa({
      agentes: [velhoComArquivo],
      arquivos: [{ file_id: 'arq-velho', filepath: '/f/velho' }],
      quebra: { 'DELETE /api/agents/:id': 500 },
    });
    // O substituto é criado (POST não passa pela quebra); o antigo não sai.
    const r = await prov(q.api, { capacidades: ['file_search'] });
    caso(
      'o agente antigo ficou (o DELETE falhou)',
      q.banco.agentes.some((a) => a.id === 'agent_velho2'),
      JSON.stringify(r),
    );
    caso(
      'e os arquivos dele também',
      q.banco.arquivos.some((f) => f.file_id === 'arq-velho'),
      JSON.stringify(q.banco.arquivos),
    );
    caso(
      'e é avisado',
      r.avisos.some((a) => /os arquivos dele ficaram/.test(a)),
      JSON.stringify(r.avisos),
    );
  }

  titulo('provisão: /api/files uma vez, expanded uma vez por agente');
  {
    const velho = (cap, id, arq) => ({
      id,
      name: s.nomeDoSentinela(cap, '22222222'),
      author: EU,
      description: s.DESCRICAO,
      updatedAt: '2026-10-01T00:00:00Z',
      tool_resources: { [s.CAPACIDADES[cap].toolResource]: { file_ids: [arq] } },
    });
    const completoA = { ...dupNovo, id: 'agent_dupC', updatedAt: '2026-10-21T00:00:00Z' };
    const completoB = { ...dupNovo, id: 'agent_dupD', updatedAt: '2026-10-20T00:00:00Z' };
    const u2 = apiFalsa({
      agentes: [
        velho('file_search', 'agent_v1', 'a1'),
        velho('contexto', 'agent_v2', 'a2'),
        completoA,
        completoB,
      ],
      arquivos: [
        { file_id: 'a1', filepath: '/f/a1' },
        { file_id: 'a2', filepath: '/f/a2' },
      ],
    });
    const r = await prov(u2.api);
    caso('sem falhas', r.falhas.length === 0, JSON.stringify(r.falhas));
    caso(
      'os antigos saíram com os arquivos',
      !u2.banco.arquivos.some((f) => ['a1', 'a2'].includes(f.file_id)),
    );
    const listas = u2.chamadas.filter((c) => c === 'GET /api/files').length;
    caso('/api/files listado uma vez na provisão inteira', listas === 1, `${listas}x`);
    const porAgente = {};
    for (const c of u2.chamadas.filter((x) => x.endsWith('/expanded'))) {
      porAgente[c] = (porAgente[c] ?? 0) + 1;
    }
    caso(
      'cada agente expandido no máximo uma vez',
      Object.values(porAgente).every((n) => n === 1),
      JSON.stringify(porAgente),
    );
  }

  titulo('provisão: PATCH de deriva preserva ferramentas extras');
  {
    const comExtra = {
      ...dupNovo,
      id: 'agent_extra',
      tools: ['web_search'],
      updatedAt: '2026-10-21T00:00:00Z',
    };
    const ex = apiFalsa({ agentes: [comExtra] });
    await prov(ex.api, { capacidades: ['file_search'] });
    const depois = ex.banco.agentes.find((a) => a.id === 'agent_extra')?.tools ?? [];
    caso('a ferramenta que faltava entra', depois.includes('file_search'), JSON.stringify(depois));
    caso('e a extra fica (união)', depois.includes('web_search'), JSON.stringify(depois));
  }

  titulo('provisão: upload pelo endpoint agents, como o cliente');
  {
    const ag = apiFalsa();
    await prov(ag.api, { capacidades: ['contexto'] });
    caso(
      'o upload da fixture vai com endpoint agents',
      ag.banco.uploads.length === 1 && ag.banco.uploads[0].endpoint === 'agents',
      JSON.stringify(ag.banco.uploads),
    );
    caso(
      'e com o agent_id e o tool_resource',
      ag.banco.uploads[0].agent_id && ag.banco.uploads[0].tool_resource === 'context',
    );
  }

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
    r7c.avisos.some((a) => /rollback: DELETE dos arquivos .* respondeu 500/.test(a)),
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
    'enforce=true com capacidades é configuração (saída 2), não vermelho',
    e.r.configuracao.some((x) => /enforce=true/.test(x)) &&
      !e.r.erros.some((x) => /enforce/.test(x)),
    JSON.stringify(e.r),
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
    'spec fora do catálogo é configuração, não [produto]',
    c.r.configuracao.some((x) => /'sumiu' do manifesto não está no catálogo/.test(x)) &&
      !c.r.erros.some((x) => /sumiu/.test(x)),
    JSON.stringify(c.r),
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
    'alvo sem modelSpecs é configuração, sem pergunta',
    semSpecs.r.configuracao.some((x) => /não tem modelSpecs/.test(x)) &&
      semSpecs.page.idas.length === 0,
    JSON.stringify(semSpecs.r),
  );
  const deAgente = await roda(
    { list: [SPEC('roteador', 'agents')] },
    { specs: ['roteador'], agente: 'roteador', ...todasCaps },
  );
  caso(
    'spec de agente não move sentinela: configuração',
    deAgente.r.configuracao.some((x) => /não serve para mover/.test(x)) &&
      deAgente.r.erros.length === 0 &&
      !deAgente.f.chamadas.includes('POST /api/agents'),
    JSON.stringify(deAgente.r),
  );
  caso('configuração dá saída 2', s.codigoDeSaida(deAgente.r) === 2);
  caso(
    '(controle) vermelho vence configuração',
    s.codigoDeSaida({ erros: ['x'], configuracao: ['y'], naoVerificados: [] }) === 1,
  );
}

// --- o executor perguntando: série, tela, quem respondeu, orçamento -----------

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Página que "funciona": navega, digita e, no clique de enviar, leva a rota a
 *  /c/<uuid> (um por envio). `tela` é o innerText. As esperas são de verdade,
 *  mas curtas, para os relógios da lib andarem. */
function paginaViva({ tela = () => '', mensagens = tela, conversa = mensagens } = {}) {
  let url = 'https://alvo/';
  const p = {
    idas: [],
    envios: [],
    url: () => url,
    prazosDeCarga: [],
    goto: async (u, o) => {
      p.idas.push(u);
      p.prazosDeCarga.push(o?.timeout);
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
    // Com o seletor das mensagens como argumento, só elas; sem, o body todo.
    // O seletor das mensagens → só elas; o de `textoDaConversa` (main e
    // toasts, sem nav/aside) → `conversa`; sem argumento → o body todo.
    evaluate: async (_fn, arg) => {
      if (arg === '[data-testid="message-body"]') {
        return mensagens();
      }
      return arg?.raizes ? conversa() : tela();
    },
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
  const PRAZOS = { ocioso: 40, api: 200, upload: 200, turno: 150, orcamento: 10 * 60 * 1000 };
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
      'turno que não fecha: o próprio job (pela rota) é parado',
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
      r.erros.some((x) => /modelo b: não perguntado — a execução foi encerrada/.test(x)),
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
    // Geração que a passagem não criou: com o grupo de concurrency, é anomalia.
    const page = paginaViva();
    const f = apiFalsa({ modelSpecs: catalogo, ativos: () => ['de-quem'] });
    const r = await roda({ api: f.api, page });
    caso('geração alheia: nada é enviado', page.envios.length === 0);
    caso('e ela NUNCA é parada', f.banco.abortos.length === 0, JSON.stringify(f.banco.abortos));
    caso(
      'e é vermelho, dizendo por quê',
      r.erros.some((x) => /não identificou .*não paro o que não criei/.test(x)),
      JSON.stringify(r.erros),
    );
  }
  {
    // Rota que não aparece, conta confirmada vazia antes do envio, e UM job
    // novo: é o deste envio — adotado e parado. Se não para, a execução encerra.
    const page = paginaViva();
    page.click = async () => {
      page.envios.push('?spec=a');
    };
    const f = apiFalsa({
      modelSpecs: catalogo,
      ativos: () => (page.envios.length > 0 ? ['sem-rota'] : []),
    });
    const r = await roda({ api: f.api, page });
    caso(
      'sem rota, um job novo: adotado e parado',
      f.banco.abortos.includes('sem-rota'),
      JSON.stringify(f.banco.abortos),
    );
    caso(
      'e, como não para, a execução encerra',
      r.erros.some((x) => /rota .*não apareceu.*ainda em andamento/.test(x)),
      JSON.stringify(r.erros),
    );
    caso('e a próxima não sai', page.envios.length === 1);
  }
  {
    // (controle) o job adotado para: a execução segue para a próxima pergunta.
    const page = paginaViva();
    page.click = async () => {
      page.envios.push('?spec=a');
    };
    const f = apiFalsa({
      modelSpecs: catalogo,
      ativos: () => (page.envios.length > 0 && f.banco.abortos.length === 0 ? ['sem-rota'] : []),
    });
    const r = await roda({ api: f.api, page });
    caso(
      '(controle) job adotado que para: a próxima sai',
      page.envios.length === 2,
      JSON.stringify(r.erros),
    );
  }
  {
    // Dois jobs novos sem rota: ninguém sabe qual é o deste envio. Nada é
    // adotado nem parado, e a execução encerra.
    const page = paginaViva();
    page.click = async () => {
      page.envios.push('?spec=a');
    };
    // Na 1ª leitura depois do envio há dois; depois o x2 termina. Adotar o
    // x1 (que ninguém sabe se é deste envio) viraria uma parada dele.
    let lidas = 0;
    const f = apiFalsa({
      modelSpecs: catalogo,
      ativos: () => {
        if (page.envios.length === 0) {
          return [];
        }
        return ++lidas === 1 ? ['x1', 'x2'] : ['x1'];
      },
    });
    const r = await roda({ api: f.api, page });
    caso(
      'sem rota, dois jobs novos: nada é adotado nem parado',
      f.banco.abortos.length === 0,
      JSON.stringify(f.banco.abortos),
    );
    caso(
      'e a execução encerra',
      r.erros.some((x) => /não identificou/.test(x)),
      JSON.stringify(r.erros),
    );
  }
  {
    // (controle) sem rota, mas a geração termina sozinha dentro da espera.
    const page = paginaViva();
    page.click = async () => {
      page.envios.push('?spec=a');
    };
    let leituras = 0;
    const f = apiFalsa({
      modelSpecs: catalogo,
      ativos: () => (page.envios.length === 1 && ++leituras < 3 ? ['sem-rota'] : []),
    });
    const r = await roda({ api: f.api, page });
    caso(
      '(controle) sem rota, geração que termina: segue para a próxima',
      page.envios.length === 2,
      JSON.stringify(r.erros),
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

  titulo('turno: pergunta de spec tem o mesmo retry');
  {
    // 1º turno da spec fechado mas respondido por outro modelo (não aplicou);
    // o retry em conversa nova acerta.
    const page = paginaViva();
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      mensagens: (cid) =>
        Number(cid.slice(-12)) === 1 ? turnoFechado('padrao') : turnoFechado('a-modelo'),
    });
    const r = await roda({ api: f.api, page, manifesto: { specs: ['a'], capacidades: [] } });
    caso('turno fechado que reprovou ganha o retry', page.envios.length === 2, JSON.stringify(r));
    caso(
      'e passa na 2ª',
      r.conferidos.includes('modelo a') && r.avisos.some((a) => /2ª tentativa/.test(a)),
      JSON.stringify(r),
    );
  }
  {
    // (controle) erro de provedor não repete.
    const page = paginaViva();
    const erro429 = [
      { messageId: 'u', isCreatedByUser: true, text: 'q' },
      {
        messageId: 'r',
        parentMessageId: 'u',
        isCreatedByUser: false,
        error: true,
        text: UPSTREAM(429),
      },
    ];
    const f = apiFalsa({ modelSpecs: { list: [SPEC('a')] }, mensagens: () => erro429 });
    const r = await roda({ api: f.api, page, manifesto: { specs: ['a'], capacidades: [] } });
    caso(
      '(controle) erro de provedor não repete',
      page.envios.length === 1 && r.erros.some((x) => /\[provedor\]/.test(x)),
      JSON.stringify(r),
    );
  }

  titulo('turno: assinatura de erro na tela');
  {
    // A frase está nas mensagens; o rótulo vem do erro ESTRUTURADO salvo.
    const page = paginaViva({ tela: () => 'An error occurred while processing the request' });
    const erroSalvo = [
      { messageId: 'u', isCreatedByUser: true, text: 'q' },
      {
        messageId: 'r',
        parentMessageId: 'u',
        isCreatedByUser: false,
        error: true,
        text: UPSTREAM(429),
      },
    ];
    const f = apiFalsa({ modelSpecs: catalogo, mensagens: () => erroSalvo });
    const r = await roda({ api: f.api, page, prazos: { ...PRAZOS, turno: 3000 } });
    caso('falha cedo, sem esperar o prazo', r.ms < 1500, `${r.ms}ms`);
    caso(
      'rótulo pelo erro salvo (upstream 429): provedor',
      r.erros.some((x) => /modelo a \[provedor\]: o turno virou erro de request/.test(x)),
      JSON.stringify(r.erros),
    );
  }
  {
    // Só a frase, sem erro estruturado salvo: não há evidência de provedor.
    const page = paginaViva({ tela: () => 'An error occurred while processing the request' });
    const f = apiFalsa({ modelSpecs: catalogo, mensagens: () => turnoAberto() });
    const r = await roda({ api: f.api, page, prazos: { ...PRAZOS, turno: 3000 } });
    caso(
      'frase sem erro estruturado: produto',
      r.erros.some((x) => /modelo a \[produto\]: o turno virou erro de request/.test(x)),
      JSON.stringify(r.erros),
    );
  }
  {
    // A frase só no body (o título de uma conversa antiga na barra lateral),
    // não nas mensagens: não é erro deste turno.
    const page = paginaViva({
      tela: () => 'An error occurred while processing the request',
      mensagens: () => 'OK',
    });
    const f = apiFalsa({
      modelSpecs: catalogo,
      mensagens: (cid) => turnoFechado(`${specDoEnvio(page, cid)}-modelo`),
    });
    const r = await roda({ api: f.api, page });
    caso(
      'assinatura fora das mensagens não derruba o turno',
      r.erros.length === 0 && r.conferidos.length === 2,
      JSON.stringify(r),
    );
  }

  {
    // A frase num TOAST do composer (fora das mensagens, dentro da área da
    // conversa): é a assinatura do incidente, e falha cedo.
    const page = paginaViva({
      mensagens: () => 'nada',
      conversa: () => 'An error occurred while processing the request',
    });
    const f = apiFalsa({ modelSpecs: catalogo, mensagens: () => turnoAberto() });
    const r = await roda({ api: f.api, page, prazos: { ...PRAZOS, turno: 3000 } });
    caso(
      'assinatura num toast fora das mensagens: falha cedo',
      r.ms < 1500 && r.erros.some((x) => /virou erro de request/.test(x)),
      `${r.ms}ms ${JSON.stringify(r.erros)}`,
    );
  }

  titulo('capacidade: 500 do rag_api no file_search');
  {
    const page = paginaViva();
    const erroRag = [
      { messageId: 'u', isCreatedByUser: true, text: 'q' },
      {
        messageId: 'r',
        parentMessageId: 'u',
        isCreatedByUser: false,
        model: 'agent_1',
        content: [
          {
            type: 'error',
            error:
              'Error processing file_search: {"status":500,"message":"rag_api: Internal Server Error"}',
          },
        ],
      },
    ];
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      mensagens: (cid) => (specDoEnvio(page, cid) === 'a' ? turnoFechado('a-modelo') : erroRag),
    });
    const r = await roda({
      api: f.api,
      page,
      manifesto: { specs: ['a'], capacidades: ['file_search'] },
    });
    caso(
      'turno de file_search com 500 do rag_api é [produto]',
      r.erros.some((x) => /sentinela file_search \[produto\]/.test(x)),
      JSON.stringify(r.erros),
    );
  }

  titulo('turno: clique que estoura o prazo não enviou');
  {
    const page = paginaViva();
    const clique = page.click;
    let tentativas = 0;
    page.click = async (...a) => {
      if (++tentativas === 1) {
        throw new Error('page.click: Timeout 12000ms exceeded');
      }
      return clique(...a);
    };
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      mensagens: () => turnoFechado('a-modelo'),
    });
    const r = await roda({ api: f.api, page, manifesto: { specs: ['a'], capacidades: [] } });
    caso(
      'clique que falhou ganha o retry (não é turno aberto)',
      r.conferidos.includes('modelo a'),
      JSON.stringify(r),
    );
    caso('e nada foi parado', f.banco.abortos.length === 0);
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
      'spec sem preset.model é configuração',
      r.configuracao.some((x) => /spec 'b' .*não tem endpoint\/model/.test(x)),
      JSON.stringify(r),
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

  titulo('capacidade: retry e tela');
  {
    // 1º turno FECHADO e vazio (não-determinismo), 2º com o fato: passa.
    const page = paginaViva();
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      mensagens: (cid) => {
        const n = Number(cid.slice(-12));
        if (specDoEnvio(page, cid) === 'a') {
          return turnoFechado('a-modelo');
        }
        return n === 1
          ? turnoFechado('agent_1', '')
          : turnoFechado('agent_1', 'A senha é LONTRA-CARMIM-8356.');
      },
    });
    const r = await roda({
      api: f.api,
      page,
      manifesto: { specs: ['a'], capacidades: ['contexto'] },
    });
    caso('turno fechado e vazio ganha o retry', page.envios.length >= 2, JSON.stringify(r.erros));
    caso('e passa na 2ª', r.conferidos.includes('contexto'), JSON.stringify(r));
  }
  {
    const FATO = s.CAPACIDADES.file_search.fato;
    const turnoFs = [
      { messageId: 'u', isCreatedByUser: true, text: 'q' },
      {
        messageId: 'r',
        parentMessageId: 'u',
        isCreatedByUser: false,
        model: 'agent_1',
        content: [
          { type: 'tool_call', tool_call: { name: 'file_search', output: FATO } },
          { type: 'text', text: `É ${FATO}.` },
        ],
      },
    ];
    // O fato está no body (o título da conversa na barra lateral), não nas mensagens.
    const page = paginaViva({ tela: () => `sidebar: ${FATO}`, mensagens: () => 'nada aqui' });
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      mensagens: (cid) => (specDoEnvio(page, cid) === 'a' ? turnoFechado('a-modelo') : turnoFs),
    });
    const r = await roda({
      api: f.api,
      page,
      manifesto: { specs: ['a'], capacidades: ['file_search'] },
      prazos: { ...PRAZOS, tela: 30 },
    });
    caso(
      'fato só fora das mensagens (sidebar) não conta como tela',
      r.erros.some((x) => /file_search .*mensagens na tela não o mostram/.test(x)),
      JSON.stringify(r.erros),
    );
    const ok = paginaViva({ tela: () => '', mensagens: () => `É ${FATO}.` });
    const g = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      mensagens: (cid) => (specDoEnvio(ok, cid) === 'a' ? turnoFechado('a-modelo') : turnoFs),
    });
    const r2 = await roda({
      api: g.api,
      page: ok,
      manifesto: { specs: ['a'], capacidades: ['file_search'] },
      prazos: { ...PRAZOS, tela: 30 },
    });
    caso(
      '(controle) fato nas mensagens passa',
      r2.conferidos.includes('file_search'),
      JSON.stringify(r2),
    );
  }

  titulo('evidência: a conversa de um vermelho fica, as de verde saem');
  {
    const page = paginaViva();
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      mensagens: () => turnoFechado('outro'),
    });
    const r = await roda({ api: f.api, page, manifesto: { specs: ['a'], capacidades: [] } });
    caso(
      'vermelho guarda a última conversa',
      r.evidencias.length === 1 && r.evidencias[0].conversaId === uuid(2),
      JSON.stringify(r.evidencias),
    );
    caso('com a URL dela', r.evidencias[0]?.url === `https://alvo/c/${uuid(2)}`);
    caso(
      'e o id vai no erro',
      r.erros.some((x) => x.includes(`/c/${uuid(2)}`)),
      JSON.stringify(r.erros),
    );
    caso(
      'renomeada como evidência',
      f.banco.renomeadas.some(
        (x) => x.conversationId === uuid(2) && x.title.startsWith(s.PREFIXO_EVIDENCIA),
      ),
    );
    caso(
      'a da 1ª tentativa sai',
      f.banco.apagadas.includes(uuid(1)) && !f.banco.apagadas.includes(uuid(2)),
      JSON.stringify(f.banco.apagadas),
    );
  }
  {
    const page = paginaViva();
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      mensagens: () => turnoFechado('a-modelo'),
    });
    const r = await roda({ api: f.api, page, manifesto: { specs: ['a'], capacidades: [] } });
    caso(
      '(controle) verde apaga a conversa e não guarda evidência',
      r.evidencias.length === 0 && f.banco.apagadas.includes(uuid(1)),
    );
  }
  {
    const FATO = s.CAPACIDADES.file_search.fato;
    const turnoFs = [
      { messageId: 'u', isCreatedByUser: true, text: 'q' },
      {
        messageId: 'r',
        parentMessageId: 'u',
        isCreatedByUser: false,
        model: 'agent_1',
        content: [
          { type: 'tool_call', tool_call: { name: 'file_search', output: FATO } },
          { type: 'text', text: `É ${FATO}.` },
        ],
      },
    ];
    const page = paginaViva();
    const morta = page.evaluate;
    page.evaluate = async (fn, arg) => {
      if (arg === '[data-testid="message-body"]') {
        throw new Error('Execution context was destroyed');
      }
      return morta(fn, arg);
    };
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      mensagens: (cid) => (specDoEnvio(page, cid) === 'a' ? turnoFechado('a-modelo') : turnoFs),
    });
    const r = await roda({
      api: f.api,
      page,
      manifesto: { specs: ['a'], capacidades: ['file_search'] },
    });
    caso(
      'julgamento que lança vira falha do turno, não da execução',
      r.erros.some((x) => /file_search .*não deu para julgar o turno/.test(x)),
      JSON.stringify(r.erros),
    );
    caso(
      'e o resto segue (a spec é conferida)',
      r.conferidos.includes('modelo a'),
      JSON.stringify(r),
    );
    caso(
      'e a conversa fica como evidência',
      r.evidencias.some((e) => e.alvo === 'file_search'),
    );
  }
  {
    // A pergunta cabe pelo custo declarado, mas a página demora mais do que
    // ele (um goto que passa do prazo): o fim do JOB chega no meio dela.
    const rapido = {
      ...PRAZOS,
      carga: 50,
      ui: 50,
      rota: 50,
      pausa: 1,
      apagar: 50,
      tela: 50,
      aborto: 20,
    };
    const custo = s.custoDaPergunta(rapido.turno, { ...s.TEMPOS, ...rapido });
    const page = paginaViva();
    const goto = page.goto;
    page.goto = async (u, o) => {
      await new Promise((r) => setTimeout(r, custo + 300));
      return goto(u, o);
    };
    // O job do turno segue gerando até alguém pará-lo.
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      mensagens: () => turnoAberto(),
      ativos: () => (page.envios.length > 0 && !f.banco.abortos.includes(uuid(1)) ? [uuid(1)] : []),
    });
    const r = await s.executarSentinelas({
      page,
      api: f.api,
      urlAlvo: 'https://alvo',
      manifesto: { specs: ['a'], agente: 'a', capacidades: [] },
      prazos: rapido,
      fim: Date.now() + custo + 100,
    });
    caso(
      'prazo que acaba no meio: a PRÓPRIA geração é parada antes de sair',
      f.banco.abortos.includes(uuid(1)),
      JSON.stringify(f.banco.abortos),
    );
    caso(
      'prazo do job que acaba no meio: não verificado, não vermelho',
      r.naoVerificados.some((x) => /prazo do job acabou/.test(x)) && r.erros.length === 0,
      JSON.stringify(r),
    );
  }

  titulo('evidências: as desta execução nunca saem');
  {
    const ev = (id, quando) => ({
      conversationId: id,
      title: `${s.PREFIXO_EVIDENCIA} x ${quando}`,
      updatedAt: quando,
    });
    const page = paginaViva();
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      mensagens: () => turnoFechado('outro'),
      conversas: [ev('velha', '2026-10-01T00:00:00Z'), ev('anterior', '2026-10-20T00:00:00Z')],
    });
    // A conversa guardada por este vermelho também aparece na listagem, e
    // como a mais recente de todas.
    const listar = f.api;
    const api = async (metodo, caminho, o) => {
      if (metodo === 'POST' && caminho === '/api/convos/update') {
        f.banco.conversas.push({
          conversationId: o.json.arg.conversationId,
          title: o.json.arg.title,
          updatedAt: '2026-10-21T23:59:59Z',
        });
      }
      return listar(metodo, caminho, o);
    };
    const r = await roda({ api, page, manifesto: { specs: ['a'], capacidades: [] } });
    const daRun = r.evidencias[0]?.conversaId;
    caso(
      'a evidência desta execução fica',
      daRun && !f.banco.apagadas.includes(daRun),
      JSON.stringify(f.banco.apagadas),
    );
    caso('das anteriores, a mais recente fica', !f.banco.apagadas.includes('anterior'));
    caso('e as mais velhas saem', f.banco.apagadas.includes('velha'));
  }

  titulo('evidências antigas: fica a mais recente');
  {
    const ev = (id, quando) => ({
      conversationId: id,
      title: `${s.PREFIXO_EVIDENCIA} x ${quando}`,
      updatedAt: quando,
    });
    const page = paginaViva();
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      mensagens: () => turnoFechado('a-modelo'),
      conversas: [
        ev('velha', '2026-10-01T00:00:00Z'),
        ev('nova', '2026-10-20T00:00:00Z'),
        ev('media', '2026-10-10T00:00:00Z'),
        { conversationId: 'do-usuario', title: 'outra coisa', updatedAt: '2026-10-21T00:00:00Z' },
      ],
    });
    await roda({ api: f.api, page, manifesto: { specs: ['a'], capacidades: [] } });
    caso(
      'as antigas saem',
      f.banco.apagadas.includes('velha') && f.banco.apagadas.includes('media'),
      JSON.stringify(f.banco.apagadas),
    );
    caso('a mais recente fica', !f.banco.apagadas.includes('nova'));
    caso('o que não é evidência não é tocado', !f.banco.apagadas.includes('do-usuario'));
  }

  titulo('turno: /c/new é carga completa (prazo de carga, não de UI)');
  {
    const page = paginaViva();
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      mensagens: () => turnoFechado('a-modelo'),
    });
    await roda({
      api: f.api,
      page,
      manifesto: { specs: ['a'], capacidades: [] },
      prazos: { ...PRAZOS, carga: 4321, ui: 99 },
    });
    caso(
      'o goto de /c/new usa o prazo de carga',
      page.prazosDeCarga.length > 0 && page.prazosDeCarga.every((x) => x === 4321),
      JSON.stringify(page.prazosDeCarga),
    );
    caso(
      'e o custo da pergunta conta as duas esperas de carga',
      s.custoDaPergunta(0, { ...s.TEMPOS, carga: 1000 }) + 2 * 9000 ===
        s.custoDaPergunta(0, { ...s.TEMPOS, carga: 10000 }),
    );
  }

  titulo('turno: não verificado por tempo');
  {
    const page = paginaViva();
    const f = apiFalsa({ modelSpecs: catalogo, mensagens: () => turnoFechado('a-modelo') });
    const r = await roda({ api: f.api, page, prazos: { ...PRAZOS, orcamento: 1000 } });
    caso('pergunta que não cabe não sai', page.envios.length === 0);
    caso('e NÃO é vermelho', r.erros.length === 0, JSON.stringify(r.erros));
    caso(
      'é "não verificado por tempo"',
      r.naoVerificados.length === 2 &&
        r.naoVerificados.every((x) => /não verificado por tempo/.test(x)),
      JSON.stringify(r.naoVerificados),
    );
    caso('saída 3', s.codigoDeSaida(r) === 3);
  }
  {
    // O file_search reserva as DUAS tentativas: com tempo para a provisão e
    // uma só, ele não começa — e o contexto, que reserva uma, começa.
    const T = { ...PRAZOS };
    const tt = { ...s.TEMPOS, ...T };
    const fs1 = s.custoDaPergunta(T.turno, tt);
    const orcamento = s.custoDaProvisao(tt) + fs1 + Math.floor(fs1 / 2);
    const page = paginaViva();
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      mensagens: () => turnoFechado('agent_1', 'A senha é LONTRA-CARMIM-8356.'),
    });
    const r = await roda({
      api: f.api,
      page,
      manifesto: { specs: ['a'], capacidades: ['file_search', 'contexto'] },
      prazos: { ...T, orcamento },
    });
    caso(
      'file_search sem as duas tentativas: não verificado, nem provisionado',
      r.naoVerificados.some((x) => /^file_search: não verificado por tempo/.test(x)) &&
        !f.banco.criados.some((c) => c.name.includes('file_search')),
      JSON.stringify(r),
    );
    caso(
      '(controle) o contexto, que reserva uma, é conferido',
      r.conferidos.includes('contexto'),
      JSON.stringify(r),
    );
  }
  caso(
    'codigoDeSaida: vermelho vence não verificado',
    s.codigoDeSaida({ erros: ['x'], naoVerificados: ['y'] }) === 1,
  );
  caso('codigoDeSaida: verde', s.codigoDeSaida({ erros: [], naoVerificados: [] }) === 0);

  titulo('provisão que falha não derruba as specs');
  {
    const page = paginaViva();
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      quebra: { 'GET /api/agents': 503 },
      mensagens: () => turnoFechado('a-modelo'),
    });
    const r = await roda({
      api: f.api,
      page,
      manifesto: { specs: ['a'], capacidades: ['file_search'] },
    });
    caso(
      'listagem que falha: a capacidade é vermelha',
      r.erros.some((x) =>
        /file_search \[produto\]: provisão falhou — GET \/api\/agents respondeu 503/.test(x),
      ),
      JSON.stringify(r.erros),
    );
    caso(
      'e a spec ainda é perguntada e conferida',
      r.conferidos.includes('modelo a'),
      JSON.stringify(r),
    );
  }
  {
    const page = paginaViva();
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      mensagens: () => turnoFechado('a-modelo'),
    });
    const ler = fs.readFileSync;
    fs.readFileSync = (arq, ...resto) => {
      if (String(arq).includes(path.join('sentinelas', 'fixtures'))) {
        throw new Error('ENOENT: fixture sumiu');
      }
      return ler(arq, ...resto);
    };
    let r;
    try {
      r = await roda({ api: f.api, page, manifesto: { specs: ['a'], capacidades: ['contexto'] } });
    } finally {
      fs.readFileSync = ler;
    }
    caso(
      'fixture que não carrega: a capacidade é vermelha',
      r.erros.some((x) => /contexto \[produto\]: provisão falhou — ENOENT/.test(x)),
      JSON.stringify(r.erros),
    );
    caso('e a spec ainda é conferida', r.conferidos.includes('modelo a'), JSON.stringify(r));
  }
}

// --- o teto é de verdade -------------------------------------------------------

const dorme = (ms) => new Promise((r) => setTimeout(r, ms));
/** Atraso de relógio tolerado nas provas cronometradas: o runner do CI é
 *  compartilhado e o setTimeout atrasa sob carga (medido: +200 ms). Ainda
 *  separa o certo do defeito que a prova pega — uma pausa não cortada passa de
 *  1 s, uma espera sem timeout explícito, de 30 s. */
const FOLGA_DE_RELOGIO = 400;

/** Página em que TODA espera gasta o prazo inteiro e só então dá certo — o pior
 *  caso de cada passo —, e a rota nunca aparece. */
function paginaLenta() {
  const p = {
    envios: 0,
    url: () => 'https://alvo/c/new',
    goto: async (_u, o) => dorme(o.timeout),
    waitForSelector: async (_s, o) => dorme(o.timeout),
    waitForFunction: async (_f, _a, o) => dorme(o.timeout),
    waitForTimeout: (ms) => dorme(ms),
    fill: async (_s, _v, o) => dorme(o.timeout),
    click: async (_s, o) => {
      p.envios++;
      await dorme(o.timeout);
    },
    evaluate: async () => '',
  };
  return p;
}

async function provasDoTeto() {
  titulo('teto: sondarAte nunca passa do prazo');
  const relogio = { waitForTimeout: (ms) => dorme(ms) };
  let ini = Date.now();
  const lenta = await sondarAte(relogio, 120, (restante) => dorme(restante), 1000);
  let ms = Date.now() - ini;
  caso(
    'fn que gasta o restante: esgota no prazo',
    lenta.esgotou === true && ms < 120 + FOLGA_DE_RELOGIO,
    `${ms}ms`,
  );
  ini = Date.now();
  const pausa = await sondarAte(relogio, 100, () => undefined, 1000);
  ms = Date.now() - ini;
  caso(
    'pausa maior que o prazo é cortada',
    pausa.esgotou === true && ms < 100 + FOLGA_DE_RELOGIO,
    `${ms}ms`,
  );
  let n = 0;
  const decide = await sondarAte(relogio, 1000, () => (++n === 3 ? 'pronto' : undefined), 5);
  caso('(controle) devolve o que fn decidiu', decide.valor === 'pronto' && n === 3);

  const T = {
    carga: 30,
    ui: 30,
    ocioso: 60,
    aborto: 40,
    rota: 60,
    pausa: 20,
    apagar: 40,
    tela: 40,
    api: 20,
    upload: 20,
  };
  const PRAZO = 100;
  // As 3 leituras iniciais correm em paralelo e levam `api`.
  const teto = s.custoDaPergunta(PRAZO, { ...s.TEMPOS, ...T }) + T.api;
  const medir = async (page, f) => {
    const ini2 = Date.now();
    const r = await s.executarSentinelas({
      page,
      api: f.api,
      urlAlvo: 'https://alvo',
      manifesto: { specs: ['a'], agente: 'a', capacidades: [] },
      prazos: { ...T, turno: PRAZO, orcamento: 60000 },
    });
    return { r, ms: Date.now() - ini2 };
  };
  // Toda chamada leva o prazo que recebeu — e a que não diz prazo leva os 30 s
  // do padrão do criarApi, estourando o teto: timeout explícito é regra.
  const demora = (_rota, o) => o?.timeoutMs ?? 30000;

  titulo('teto: pior caso SEM rota (adoção e parada) cabe em custoDaPergunta');
  {
    const page = paginaLenta();
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      ativos: () => (page.envios > 0 ? ['novo'] : []),
      demora,
    });
    const { r, ms: gasto } = await medir(page, f);
    caso(
      'o caminho foi exercido (sem rota: job único adotado, parado, e não parou)',
      f.banco.abortos.includes('novo') &&
        r.erros.some((x) => /não apareceu.*ainda em andamento/.test(x)),
      JSON.stringify(r.erros),
    );
    caso(
      `levou ${gasto}ms, dentro do teto calculado (${teto}ms)`,
      gasto <= teto + FOLGA_DE_RELOGIO,
      `${gasto}ms > ${teto}ms`,
    );
  }

  titulo('teto: pior caso COM rota e parada cabe em custoDaPergunta');
  {
    const page = paginaLenta();
    page.url = () => (page.envios > 0 ? `https://alvo/c/${uuid(1)}` : 'https://alvo/c/new');
    const f = apiFalsa({
      modelSpecs: { list: [SPEC('a')] },
      ativos: () => (page.envios > 0 ? [uuid(1)] : []),
      mensagens: () => turnoAberto(),
      demora,
    });
    const { r, ms: gasto } = await medir(page, f);
    caso(
      'o caminho foi exercido (turno não fechou, parada pedida)',
      f.banco.abortos.includes(uuid(1)) &&
        r.erros.some((x) => /geração ainda em andamento/.test(x)),
      JSON.stringify(r.erros),
    );
    caso(
      `levou ${gasto}ms, dentro do teto calculado (${teto}ms)`,
      gasto <= teto + FOLGA_DE_RELOGIO,
      `${gasto}ms > ${teto}ms`,
    );
  }

  titulo('URL canônica (a chave do grupo de concurrency)');
  const url = (u) =>
    spawnSync(process.execPath, [path.join(__dirname, 'smoke-url.cjs')], {
      env: { PATH: process.env.PATH, URL_ALVO: u },
      encoding: 'utf8',
      timeout: 10000,
    });
  caso('canônica passa', url('https://app.labschat.ai').status === 0);
  caso('vazia (o cron) passa: o padrão é canônico', url('').status === 0);
  for (const u of [
    'https://App.labschat.ai',
    'https://app.labschat.ai/',
    'http://app.labschat.ai',
    'https://app.labschat.ai/c',
    'https://app.labschat.ai:443',
    'https://app.labschat.ai?x=1',
  ]) {
    const r = url(u);
    caso(
      `${u} recusada com saída 2`,
      r.status === 2 && /forma canônica/.test(r.stderr),
      `${r.status} ${r.stderr}`,
    );
  }

  titulo('workflows');
  const ler = (nome) =>
    fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', nome), 'utf8');
  const smokeWf = ler('labschat-browser-smoke.yml');
  const sentWf = ler('labschat-sentinelas.yml');
  const grupoDe = (wf) => wf.match(/^ {2}group: (.+)$/m)?.[1] ?? '';
  const GRUPO = "smoke-${{ inputs.url || 'https://app.labschat.ai' }}";
  caso('smoke: um grupo por URL para todas as runs', grupoDe(smokeWf) === GRUPO, grupoDe(smokeWf));
  caso(
    'sentinelas: o MESMO grupo (nunca juntos na conta)',
    grupoDe(sentWf) === GRUPO,
    grupoDe(sentWf),
  );
  for (const [nome, wf] of [
    ['smoke', smokeWf],
    ['sentinelas', sentWf],
  ]) {
    caso(`${nome}: sem cancel-in-progress`, /cancel-in-progress: false/.test(wf));
    caso(
      `${nome}: PLAYWRIGHT_VERSION fixa`,
      /^env:\n(?:\s*#.*\n)*\s+PLAYWRIGHT_VERSION: '\d+\.\d+\.\d+'/m.test(wf),
    );
    caso(
      `${nome}: URL conferida antes de instalar`,
      wf.indexOf('node scripts/smoke-url.cjs') > 0 &&
        wf.indexOf('node scripts/smoke-url.cjs') < wf.indexOf('Instalar playwright'),
    );
  }
  const minutos = (wf) => Number(wf.match(/timeout-minutes: (\d+)/)?.[1]);
  caso('smoke: de volta aos 20 min de antes', minutos(smokeWf) === 20, String(minutos(smokeWf)));
  caso(
    'smoke: sem sentinelas',
    !/sentinelas:/.test(smokeWf.split('jobs:')[0]) && !/SMOKE_SENTINELAS/.test(smokeWf),
  );
  caso(
    'sentinelas: 30 min, igual ao JOB_MS da lib',
    minutos(sentWf) === 30 && s.JOB_MS === 30 * 60000,
    String(minutos(sentWf)),
  );
  caso(
    'sentinelas: run-name "labschat-sentinelas <url>"',
    /run-name: \$\{\{ format\('labschat-sentinelas \{0\}'/.test(sentWf),
  );
  caso(
    'sentinelas: o primeiro passo grava o início do job',
    /steps:\n(?:\s*#.*\n)*\s+- name: Início do job\n\s+run: echo "SENTINELAS_INICIO_JOB=\$\(date \+%s\)" >> "\$GITHUB_ENV"/.test(
      sentWf,
    ),
  );
  caso(
    'sentinelas: o veredito sobe como artifact, sempre',
    /name: Veredito para o gate\n\s+if: always\(\)[\s\S]*?name: sentinelas-veredito/.test(sentWf),
  );
  caso(
    'sentinelas: só dispatch, manifesto obrigatório',
    !/schedule:/.test(sentWf) &&
      /sentinelas:\n\s+description: [^\n]*\n\s+required: true/.test(sentWf),
  );

  titulo('prazo a partir do início do JOB');
  {
    const agora = Date.parse('2026-10-21T12:00:00Z');
    const inicio = agora / 1000 - 300;
    const fim = s.fimDoScript({ inicioJobSeg: String(inicio), agora });
    caso(
      'fim = início do job + timeout − instalação − folga de saída',
      fim === inicio * 1000 + s.JOB_MS - s.INSTALACAO_MS - s.FOLGA_MS,
    );
    caso(
      'setup lento encurta o que sobra (nunca passa do job)',
      fim - agora === s.JOB_MS - s.INSTALACAO_MS - s.FOLGA_MS - 300000,
    );
    caso(
      'a folga de saída cobre a parada final e a saída',
      s.FOLGA_MS === s.PARADA_FINAL_MS + s.SAIDA_MS,
    );
    caso('saída de pelo menos 90 s (screenshot, close, upload do artifact)', s.SAIDA_MS >= 90000);
    caso(
      'prazoEsgotado: no fim (e 1 s antes) sim; antes disso, não',
      s.prazoEsgotado(1000, 1000) && s.prazoEsgotado(2000, 1000) && !s.prazoEsgotado(5000, 1000),
    );
    caso(
      'sem o início (uso local): agora + teto',
      s.fimDoScript({ inicioJobSeg: undefined, agora }) === agora + s.TETO_DO_SCRIPT_MS,
    );
  }

  titulo('veredito para o gate');
  {
    const r = {
      erros: [],
      configuracao: [],
      naoVerificados: ['x: não verificado'],
      conferidos: ['modelo a'],
      avisos: [],
      evidencias: [],
    };
    const v = s.montarVeredito(r, { url: 'https://alvo' });
    caso(
      'não verificado: código 3, veredito nao_verificado',
      v.codigo === 3 && v.veredito === 'nao_verificado',
    );
    caso(
      'itens por classe',
      v.itens.naoVerificados.length === 1 && v.itens.conferidos[0] === 'modelo a',
    );
    const vv = s.montarVeredito(
      { ...r, erros: ['e'], evidencias: [{ alvo: 'a', conversaId: 'c', url: 'u' }] },
      { url: 'x' },
    );
    caso(
      'vermelho: código 1 com as evidências',
      vv.codigo === 1 && vv.veredito === 'vermelho' && vv.evidencias.length === 1,
    );
    caso(
      'o resumo em Markdown traz veredito e evidências',
      /Sentinelas: vermelho \(saída 1\)/.test(s.resumoDoVeredito(vv)) &&
        /a: u/.test(s.resumoDoVeredito(vv)),
    );
    const d = `sha256:${'a'.repeat(64)}`;
    caso('veredito sem digest declarado: null', v.digest === null);
    caso(
      'veredito carrega o digest declarado',
      s.montarVeredito(r, { url: 'x', digest: d }).digest === d,
    );
    caso(
      'digest fora da forma sha256:<64 hex> vira null',
      [`sha256:${'A'.repeat(64)}`, 'sha256:abc', `${d}\n`, 'latest', 42].every(
        (x) => s.digestDaImagem(x) === null,
      ),
    );
    caso(
      'o resumo em Markdown traz a imagem',
      new RegExp(`Imagem: ${d}`).test(
        s.resumoDoVeredito(s.montarVeredito(r, { url: 'x', digest: d })),
      ),
    );
    caso('anotação escapada como a spec', s.escaparAnotacao('100%\r\nfim') === '100%25%0D%0Afim');
  }

  titulo('teto do script de sentinelas');
  caso(
    'teto + instalação + folga = o job',
    s.TETO_DO_SCRIPT_MS + s.INSTALACAO_MS + s.FOLGA_MS === s.JOB_MS,
  );
  const pior = s.custoDoCaminhoObrigatorio(45000, 30000);
  caso(
    `o caminho obrigatório no pior caso (${pior / 1000}s) cabe no teto (${s.TETO_DO_SCRIPT_MS / 1000}s)`,
    pior <= s.TETO_DO_SCRIPT_MS,
    `${pior} > ${s.TETO_DO_SCRIPT_MS}`,
  );
  caso(
    'ele conta navegador, login, leituras iniciais, fixtures, provisão e as DUAS tentativas',
    pior ===
      s.NAVEGADOR_MS +
        s.custoDoLogin(45000, 30000) +
        s.TEMPOS.api +
        s.FIXTURES_MS +
        s.custoDaProvisao({ ...s.TEMPOS, carga: 45000 }) +
        2 * s.custoDaPergunta(s.CAPACIDADES.file_search.prazoMs, { ...s.TEMPOS, carga: 45000 }),
  );
  caso('folga de saída de pelo menos 90 s', s.SAIDA_MS >= 90000);
  caso(
    'chromium.launch com timeout explícito dentro do que se conta',
    s.LANCAR_MS < s.NAVEGADOR_MS,
  );

  caso(
    'o login frio sai dos prazos, não de um número fixo',
    s.custoDoLogin(60000, 30000) > s.custoDoLogin(45000, 30000),
  );
}

// --- o lib do smoke: parada própria, prazo por passagem, criarApi -------------

async function provasDoLibDoSmoke() {
  const relogio = { waitForTimeout: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))) };

  titulo('screenshot compartilhado (smoke e sentinelas)');
  {
    const { screenshot } = require('./lib/smoke.cjs');
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinelas-foto-'));
    const fotos = [];
    const avisos = [];
    const quebrada = {
      evaluate: async () => {
        throw new Error('Execution context was destroyed');
      },
      screenshot: async (o) => fotos.push(o.path),
    };
    await screenshot(quebrada, { dir, nome: 'x', avisar: (m) => avisos.push(m) });
    caso(
      'limpeza do e-mail que falha é avisada',
      avisos.some((a) => /limpar o campo de e-mail/.test(a)),
      JSON.stringify(avisos),
    );
    caso('e a foto sai mesmo assim', fotos.length === 1 && fotos[0].endsWith('x.png'));
    let limpou = false;
    const boa = { evaluate: async () => (limpou = true), screenshot: async () => null };
    await screenshot(boa, { dir, nome: 'y' });
    caso('(controle) limpa o e-mail antes da foto', limpou);
    const nenhuma = {
      evaluate: async () => fotos.push('!'),
      screenshot: async () => fotos.push('!'),
    };
    await screenshot(nenhuma, { dir: '', nome: 'z' });
    caso('sem dir, nada', !fotos.includes('!'));
    fs.rmSync(dir, { recursive: true, force: true });
  }

  titulo('turnoComVez: o contrato que a passagem 4 e os sentinelas compartilham');
  {
    const T = { ocioso: 60, aborto: 20, rota: 40 };
    const pagina = (rotaApos) => {
      const p = {
        cliques: 0,
        url: () => (rotaApos && p.cliques > 0 ? `https://alvo/c/${uuid(7)}` : 'https://alvo/c/new'),
        waitForTimeout: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
        evaluate: async () => '',
      };
      return p;
    };
    // Conta ocupada antes: não envia.
    const ocupada = pagina(true);
    let enviou = false;
    const f1 = apiFalsa({ ativos: () => ['alguem'] });
    const r1 = await turnoComVez(ocupada, f1.api, {
      t: T,
      prazoMs: 100,
      enviar: async () => {
        enviou = true;
      },
    });
    caso(
      'conta com geração antes: não envia',
      !enviou && r1.naoEnviado === true && r1.encerrar === true,
      JSON.stringify(r1),
    );
    caso('e não para o que não criou', f1.banco.abortos.length === 0);
    // Sem rota, um job novo: adotado e parado antes de sair.
    const semRota = pagina(false);
    const f2 = apiFalsa({
      ativos: () => (semRota.cliques > 0 && f2.banco.abortos.length === 0 ? ['meu'] : []),
    });
    const r2 = await turnoComVez(semRota, f2.api, {
      t: T,
      prazoMs: 100,
      enviar: async () => {
        semRota.cliques++;
      },
    });
    caso(
      'sem rota: o único job novo é adotado e parado',
      f2.banco.abortos.includes('meu'),
      JSON.stringify(f2.banco.abortos),
    );
    caso('e, parado, a conta fica livre (não encerra)', !r2.encerrar, JSON.stringify(r2));
    // `fim` corta as esperas: um prazo de turno longo não passa do fim.
    const lenta = pagina(true);
    const f3 = apiFalsa({ mensagens: () => turnoAberto() });
    const ini = Date.now();
    await turnoComVez(lenta, f3.api, {
      t: T,
      prazoMs: 60000,
      fim: Date.now() + 300,
      enviar: async () => {
        lenta.cliques++;
      },
    });
    const ms = Date.now() - ini;
    caso(`o fim corta o turno (${ms}ms, prazo de 60 s)`, ms < 300 + FOLGA_DE_RELOGIO, `${ms}ms`);
  }

  titulo('entrar respeita o fim');
  {
    const prazos = [];
    const page = {
      goto: async (_u, o) => prazos.push(o.timeout),
      url: () => 'https://app.labschat.ai/login',
      waitForSelector: async (_s, o) => prazos.push(o.timeout),
      fill: async (_s, _v, o) => prazos.push(o.timeout),
      click: async (_s, o) => prazos.push(o.timeout),
      locator: () => ({ count: async () => 0 }),
    };
    await entrar(page, {
      url: 'https://app.labschat.ai',
      usuario: 'u',
      senha: 'p',
      timeoutMs: 45000,
      acaoMs: 30000,
      permitido: () => true,
      fim: Date.now() + 2000,
    });
    caso(
      'nenhuma espera do login passa do fim',
      prazos.length >= 6 && prazos.every((x) => x <= 2000),
      JSON.stringify(prazos),
    );
  }

  titulo('capturarAuth ignora os pedidos do próprio script');
  {
    const ouvintes = [];
    const page = { on: (_e, fn) => ouvintes.push(fn) };
    const obter = capturarAuth(page);
    const req = (auth, proprio) => ({
      url: () => 'https://alvo/api/x',
      headers: () => ({ authorization: auth, ...(proprio ? { [CABECALHO_PROPRIO]: '1' } : {}) }),
    });
    ouvintes[0](req('Bearer novo-da-spa'));
    ouvintes[0](req('Bearer velho-do-script', true));
    caso(
      'o token da SPA fica; o eco do script não o sobrescreve',
      obter() === 'Bearer novo-da-spa',
      obter(),
    );
    let marca = null;
    await criarApi({ evaluate: async (_fn, args) => (marca = args.marca) }, () => null)(
      'GET',
      '/x',
    );
    caso('criarApi marca os próprios pedidos', marca === CABECALHO_PROPRIO);
  }

  titulo('criarApi: o evaluate que rejeita vira { erro }');
  {
    const morta = {
      evaluate: async () => {
        throw new Error('page.evaluate: Execution context was destroyed\nmais linhas');
      },
    };
    let lancou = false;
    const r = await criarApi(morta, () => null)('GET', '/api/x').catch(() => {
      lancou = true;
    });
    caso('não rejeita', !lancou);
    caso(
      'devolve { erro } com a causa',
      /context was destroyed/.test(r?.erro ?? ''),
      JSON.stringify(r),
    );
  }

  titulo('esperarTurno compartilhado (passagens 4 e sentinelas)');
  {
    const comAnexo = [
      { messageId: 'u0', isCreatedByUser: true, text: 'outra' },
      { messageId: 'u1', isCreatedByUser: true, files: [{ file_id: 'f1' }] },
      { messageId: 'r1', parentMessageId: 'u1', isCreatedByUser: false, text: 'li o anexo' },
    ];
    const pagina = (mensagens) => ({
      evaluate: async () => mensagens,
      waitForTimeout: relogio.waitForTimeout,
    });
    const api = async () => ({ status: 200, corpo: JSON.stringify(comAnexo) });
    const r = await esperarTurno(pagina(''), api, 'c', 500, {
      acharPergunta: (msgs) => msgs.find((m) => m.files?.some((f) => f.file_id === 'f1')),
    });
    caso(
      'acha o turno pela pergunta que quem chama escolhe',
      r.ok === true && r.texto === 'li o anexo',
      JSON.stringify(r),
    );
    const padrao = await esperarTurno(pagina(''), api, 'c', 100);
    caso(
      '(controle) o padrão é a primeira do usuário (aqui, sem resposta: não fecha)',
      padrao.aberto === true,
      JSON.stringify(padrao),
    );
    const naTela = await esperarTurno(
      pagina('An error occurred while processing the request'),
      api,
      'c',
      2000,
    );
    caso(
      'assinatura NAS MENSAGENS falha cedo, marcando aberto',
      naTela.aberto === true && /erro de request/.test(naTela.falha),
      JSON.stringify(naTela),
    );
  }
}

// --- o smoke de verdade, nos casos que saem antes do navegador ----------------

function sentinelas(env, url = 'https://app.labschat.ai') {
  return spawnSync(process.execPath, [path.join(__dirname, 'sentinelas.cjs'), url], {
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8',
    timeout: 20000,
  });
}

function provasDeSaida() {
  titulo('scripts/sentinelas.cjs: o veredito também na saída de configuração');
  {
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinelas-veredito-'));
    const r = sentinelas({
      SMOKE_SENTINELAS: '{x',
      SENTINELAS_VEREDITO: path.join(dir, 'v.json'),
      GITHUB_STEP_SUMMARY: path.join(dir, 's.md'),
    });
    const v = JSON.parse(fs.readFileSync(path.join(dir, 'v.json'), 'utf8'));
    caso(
      'o artifact diz configuração, código 2',
      r.status === 2 && v.codigo === 2 && v.veredito === 'configuracao',
      JSON.stringify(v),
    );
    caso(
      'e o step summary também',
      /Sentinelas: configuracao/.test(fs.readFileSync(path.join(dir, 's.md'), 'utf8')),
    );
    fs.rmSync(dir, { recursive: true, force: true });
  }

  titulo('scripts/sentinelas.cjs: configuração sai 2, antes do navegador');
  const M = '{"specs":["a"]}';
  const casos = [
    ['sem manifesto', {}, /sem SMOKE_SENTINELAS/],
    [
      'manifesto torto',
      { SMOKE_SENTINELAS: '{specs:', SMOKE_USER: 'u', SMOKE_PASS: 'p' },
      /não é JSON/,
    ],
    ['sem credencial', { SMOKE_SENTINELAS: M }, /SMOKE_USER e SMOKE_PASS/],
    [
      'SMOKE_TIMEOUT_MS que estoura o teto',
      { SMOKE_SENTINELAS: M, SMOKE_USER: 'u', SMOKE_PASS: 'p', SMOKE_TIMEOUT_MS: '200000' },
      /passa do teto/,
    ],
  ];
  for (const [nome, env, re] of casos) {
    const r = sentinelas(env);
    caso(`${nome}: saída 2`, r.status === 2, `status ${r.status}`);
    caso(`${nome}: diz por quê`, re.test(r.stderr + r.stdout), r.stderr);
  }
  const fora = sentinelas(
    { SMOKE_SENTINELAS: M, SMOKE_USER: 'u', SMOKE_PASS: 'p' },
    'https://outro.example.com',
  );
  caso(
    'host fora da lista: saída 2, sem digitar credencial',
    fora.status === 2 && /recuso digitar credencial/.test(fora.stderr),
    fora.stderr,
  );
  const anot = sentinelas({ SMOKE_SENTINELAS: '{x', GITHUB_ACTIONS: 'true' });
  caso(
    'no Actions vira anotação de título fixo',
    /^::error title=sentinelas-configuracao::/m.test(anot.stdout),
    anot.stdout,
  );
}

(async () => {
  await provasDeProvisao();
  await provasDoExecutor();
  await provasDoTurno();
  await provasDoTeto();
  await provasDoLibDoSmoke();
  provasDeSaida();
  const matriz = spawnSync(process.execPath, [path.join(__dirname, 'matriz.selftest.cjs')], {
    encoding: 'utf8',
    timeout: 30000,
  });
  caso('matriz ao vivo: prova offline', matriz.status === 0, matriz.stdout + matriz.stderr);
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
