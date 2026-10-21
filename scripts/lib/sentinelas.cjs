/*
 * Passagem "sentinelas" do browser-smoke: agentes de teste que provam, depois de
 * cada deploy, que o que o cliente usa responde — busca em arquivo, arquivo de
 * contexto e um modelo por provedor.
 *
 * Nasceu do incidente da 0.7 (labschat-ansible #249): a promoção conferia só a
 * infraestrutura, nenhum teste exercitava o RAG, e os clientes ficaram três
 * dias sem ele. Plano: Gestao/06-planos/plano-sentinelas.md, passo 2.
 *
 * Duas metades:
 *
 *   - PROVISÃO idempotente, pela API do app, com a conta de smoke como autora.
 *     O agente se chama `zz-sentinela-<capacidade>-<hash8 da fixture>`: fixture
 *     nova é agente novo, e o antigo é apagado. A ACL fica só OWNER (é o que o
 *     create concede), sem compartilhamento, promoção nem categoria escolhida;
 *     USER de cliente não o vê, ADMIN vê — por isso o nome e a descrição dizem
 *     o que ele é (decisão de 21/10, Gestao/05-decisoes).
 *   - VERIFICAÇÃO pela UI: a pergunta é digitada no composer, como um usuário
 *     faria, e o turno é conferido NO SERVIDOR (`GET /api/messages`).
 *
 * Regras que não se negociam aqui, porque a frota bane a conta de smoke:
 *
 *   - mensagens SEMPRE em série — o limite é 2 simultâneas por usuário, e cada
 *     violação soma para o ban. "Em série" é conferido NO SERVIDOR antes de
 *     cada envio (`GET /api/agents/chat/active` vazio), não presumido do fim
 *     da espera: um turno que estoura o prazo segue gerando. Se a conta não
 *     fica ociosa nem depois de pedir a parada, a passagem termina vermelha
 *     sem mandar mais nada;
 *   - toda chamada sai da página (`fetch` no contexto do navegador), com o
 *     User-Agent dele: chamada sem User-Agent de navegador é ban imediato;
 *   - só modelos do catálogo do alvo (`modelSpecs`): modelo fora de
 *     `available` soma 5 de score.
 *
 * O que fica de fora desta entrega: MCP (passo 7 do plano) e qualquer
 * auto-reparo. Um sentinela que existe e falha — na verificação, ou por ter
 * perdido os arquivos — NÃO é recriado: recriar reindexa, e reindexar
 * esconderia justamente a regressão da 0.7. Quem apaga o agente quebrado é o
 * operador, depois de entender o vermelho. A única recriação sem fixture nova
 * é a de provisão comprovadamente interrompida (ver DESCRICAO_PROVISORIA).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  idDaConversa,
  lerCorpoDoUpload,
  vereditoDaResposta,
  mensagensDaLeitura,
  ASSINATURA_ERRO_REQUEST,
} = require('./smoke.cjs');

const PREFIXO = 'zz-sentinela-';
const DESCRICAO = 'teste automático Capybara Labs — não usar';
// A marca de provisão incompleta: o agente nasce com ela e só a perde depois de
// o arquivo ser conferido. Sem arquivo E com a marca é provisão interrompida
// (recria); sem arquivo e SEM a marca é um sentinela pronto que perdeu os
// arquivos — a regressão que ele existe para pegar, e por isso vermelho.
const DESCRICAO_PROVISORIA = `${DESCRICAO} (provisão em andamento)`;
// Sem nenhum dos fatos: o de contexto, em particular, só vale se não puder ser
// tirado das instruções.
const INSTRUCOES =
  'Agente de teste automático da Capybara Labs. Responda de forma curta, ' +
  'usando apenas o conteúdo dos arquivos deste agente.';
const DIR_FIXTURES = path.join(__dirname, '..', 'sentinelas', 'fixtures');

/**
 * Uma entrada por capacidade. O `fato` é inventado e está SÓ na fixture: a
 * prova (scripts/sentinelas.selftest.cjs) confere que ele está lá e que não
 * vazou para a pergunta nem para as instruções.
 *
 * 240 s no file_search, não 180: a 0.7 reindexa por agente na primeira busca
 * depois de mudar o esquema de vetores, e com um arquivo só isso leva uns 20 s
 * a mais em cima da fila e da geração.
 */
const CAPACIDADES = {
  file_search: {
    fixture: 'file_search.txt',
    toolResource: 'file_search',
    tools: ['file_search'],
    fato: 'ZEBRA-QUARTZO-4172',
    pergunta:
      'Qual é o código de acesso do cofre da sala de máquinas do Farol de Itaputanga? ' +
      'Procure nos arquivos e responda só com o código.',
    prazoMs: 240000,
  },
  contexto: {
    fixture: 'contexto.txt',
    toolResource: 'context',
    tools: [],
    fato: 'LONTRA-CARMIM-8356',
    pergunta: 'Qual é a senha da balança comunitária da cooperativa? Responda só com a senha.',
    prazoMs: 180000,
  },
};

const PERGUNTA_MODELO = 'Teste automático da Capybara Labs: responda apenas com a palavra OK.';
const PRAZO_MODELO_MS = 180000;
// Um por provedor: a frota tem no máximo 5 hoje. O teto é o que torna o
// orçamento abaixo honesto — cada spec custa até um turno inteiro.
const MAX_SPECS = 6;

/**
 * Tempo da passagem, do fim do login ao último turno. Cada pergunta só COMEÇA
 * se o pior caso dela (`custoDaPergunta`) cabe no que resta; a que não cabe
 * vira erro sem ser enviada. É o que dá um teto ao job, em vez de uma soma de
 * prazos que cresce com o manifesto: o timeout-minutes do workflow e o
 * run_budget do smoke-gate.sh (labschat-ansible) se calculam a partir daqui.
 */
const ORCAMENTO_MS = 20 * 60 * 1000;
// Espera pela conta ociosa, antes e depois do pedido de parada.
const OCIOSO_MS = 30000;
// A rota /c/<uuid> aparece logo depois do envio.
const ROTA_MS = 30000;

/** O pior caso de UMA pergunta: conta ociosa (2 esperas, com parada no meio),
 *  as quatro esperas da UI até o envio, a rota, o turno, e a parada depois de
 *  um turno que não fechou. */
function custoDaPergunta(prazoMs, timeoutMs, ociosoMs = OCIOSO_MS) {
  return 4 * ociosoMs + 4 * timeoutMs + 1000 + ROTA_MS + prazoMs;
}

/** Maiúsculas, sem acento e com qualquer pontuação virando espaço: o fato
 *  `ZEBRA-QUARTZO-4172` casa "zebra quartzo 4172" e "**ZEBRA-QUARTZO-4172**". */
function normalizar(texto) {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

/** Por palavra inteira: "4172" não casa dentro de "41720". */
function contemFato(texto, fato) {
  return ` ${normalizar(texto)} `.includes(` ${normalizar(fato)} `);
}

function hash8(conteudo) {
  return crypto.createHash('sha256').update(conteudo).digest('hex').slice(0, 8);
}

function nomeDoSentinela(capacidade, hash) {
  return `${PREFIXO}${capacidade}-${hash}`;
}

/** Lê as fixtures e confere que cada fato está na sua. Lança: fixture sem o
 *  fato é defeito deste repositório, não do alvo. */
function carregarFixtures(capacidades, dir = DIR_FIXTURES) {
  const fixtures = {};
  for (const cap of capacidades) {
    const def = CAPACIDADES[cap];
    const conteudo = fs.readFileSync(path.join(dir, def.fixture), 'utf8');
    if (!contemFato(conteudo, def.fato)) {
      throw new Error(`a fixture ${def.fixture} não contém o fato ${def.fato}`);
    }
    const hash = hash8(conteudo);
    fixtures[cap] = { conteudo, hash, nome: nomeDoSentinela(cap, hash) };
  }
  return fixtures;
}

/**
 * O manifesto vem do inventário (labschat-ansible, passo 3 do plano), por env,
 * nunca interpolado em shell:
 *
 *   { "specs": ["<spec>", ...], "agente": "<spec>", "capacidades": ["file_search", "contexto"] }
 *
 *   - `specs`: nomes do catálogo (`modelSpecs`) do alvo, um por provedor, o
 *     mais barato de cada — cada um recebe uma pergunta curta;
 *   - `agente`: qual daquelas specs move os agentes-sentinela (padrão: a
 *     primeira). Tem de estar em `specs`: o agente só usa modelo que o
 *     manifesto já declara servido;
 *   - `capacidades`: padrão, todas as desta entrega. `[]` deixa só os modelos.
 *
 * Ausente ou vazio → `{ pulada }`: o cron e o uso local seguem sem manifesto.
 * Qualquer outra coisa fora da forma → `{ erro }`, inclusive chave
 * desconhecida: um `capacidade` no singular viraria "todas" em silêncio.
 */
function lerManifesto(bruto) {
  if (bruto == null || String(bruto).trim() === '') {
    return { pulada: true };
  }
  let dado;
  try {
    dado = JSON.parse(bruto);
  } catch (e) {
    return { erro: `SMOKE_SENTINELAS não é JSON — ${e.message}` };
  }
  if (dado == null || typeof dado !== 'object' || Array.isArray(dado)) {
    return { erro: 'SMOKE_SENTINELAS tem de ser um objeto { specs, agente?, capacidades? }' };
  }
  const desconhecidas = Object.keys(dado).filter(
    (k) => !['specs', 'agente', 'capacidades'].includes(k),
  );
  if (desconhecidas.length > 0) {
    return { erro: `SMOKE_SENTINELAS com chave desconhecida: ${desconhecidas.join(', ')}` };
  }
  const { specs, agente, capacidades } = dado;
  if (!Array.isArray(specs) || specs.length === 0 || specs.length > MAX_SPECS) {
    return { erro: `SMOKE_SENTINELAS.specs tem de ser uma lista de 1 a ${MAX_SPECS} nomes` };
  }
  if (!specs.every((s) => typeof s === 'string' && s.trim() !== '' && s === s.trim())) {
    return { erro: 'SMOKE_SENTINELAS.specs só aceita nomes não vazios, sem espaço nas pontas' };
  }
  if (new Set(specs).size !== specs.length) {
    return { erro: 'SMOKE_SENTINELAS.specs tem nome repetido' };
  }
  if (agente !== undefined && (typeof agente !== 'string' || !specs.includes(agente))) {
    return { erro: 'SMOKE_SENTINELAS.agente tem de ser um dos nomes de specs' };
  }
  let caps = Object.keys(CAPACIDADES);
  if (capacidades !== undefined) {
    if (!Array.isArray(capacidades) || new Set(capacidades).size !== capacidades.length) {
      return { erro: 'SMOKE_SENTINELAS.capacidades tem de ser uma lista sem repetição' };
    }
    const fora = capacidades.filter((c) => !Object.hasOwn(CAPACIDADES, c));
    if (fora.length > 0) {
      return {
        erro:
          `SMOKE_SENTINELAS.capacidades desconhecida: ${fora.join(', ')} ` +
          `(conhecidas: ${Object.keys(CAPACIDADES).join(', ')})`,
      };
    }
    caps = capacidades;
  }
  return { manifesto: { specs, agente: agente ?? specs[0], capacidades: caps } };
}

/**
 * Decide, sobre a lista de agentes que a conta vê, o que fica e o que sai.
 *
 * Só olha agentes DA PRÓPRIA conta: um agente de outro autor com o mesmo nome
 * (compartilhado, público) nunca é reaproveitado nem apagado. Por capacidade:
 * o mais recente com o nome atual fica; os duplicados dele e os de hash antigo
 * são candidatos a sair (`apagar`, com a capacidade, porque só saem depois de
 * o substituto daquela capacidade estar pronto). Prefixo de capacidade fora do manifesto é deixado em paz — outra
 * configuração do mesmo alvo pode usá-lo.
 */
function planejar(agentes, { userId, desejados }) {
  const meus = agentes.filter(
    (a) =>
      a != null &&
      String(a.author) === String(userId) &&
      typeof a.name === 'string' &&
      a.name.startsWith(PREFIXO),
  );
  const manter = {};
  const apagar = [];
  for (const [cap, nome] of Object.entries(desejados)) {
    const iguais = meus
      .filter((a) => a.name === nome)
      .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
    manter[cap] = iguais[0] ?? null;
    const sobra = [
      ...iguais.slice(1),
      ...meus.filter((a) => a.name.startsWith(`${PREFIXO}${cap}-`) && a.name !== nome),
    ];
    apagar.push(...sobra.map((agente) => ({ cap, agente })));
  }
  return { manter, apagar };
}

/**
 * Rótulo da falha de um turno. "provedor" é o que o deploy não causou — limite
 * de taxa, 5xx, stream que o provedor fechou — e o operador roda de novo;
 * "produto" é o resto, e é o que o gate existe para pegar. Não há bypass: o
 * rótulo só diz onde olhar.
 */
const PROVEDOR =
  /\b(429|50[0-4]|529)\b|rate.?limit|too many requests|overloaded|service unavailable|bad gateway|gateway time-?out|model_rate_limit|upstream_model_error|model_stream_(closed|stalled)|ECONNRESET|ETIMEDOUT/i;

function classificarFalha(detalhe) {
  return PROVEDOR.test(String(detalhe ?? '')) ? 'provedor' : 'produto';
}

/** A saída de uma chamada de ferramenta, como texto (o agents grava string, mas
 *  não custa aceitar objeto). */
function saidaDaChamada(chamada) {
  const saida = chamada?.output;
  return typeof saida === 'string' ? saida : JSON.stringify(saida ?? '');
}

/**
 * file_search: a asserção DETERMINÍSTICA é a chamada de ferramenta salva no
 * turno, cuja saída contém o fato — não depende do modelo. A resposta conter o
 * fato é a segunda metade, e é a que o retry cobre.
 */
function vereditoFileSearch(resposta, texto, fato) {
  const chamadas = (Array.isArray(resposta?.content) ? resposta.content : [])
    .filter((p) => p?.type === 'tool_call' && p.tool_call?.name === 'file_search')
    .map((p) => p.tool_call);
  if (chamadas.length === 0) {
    return { falha: 'o turno não tem chamada file_search — a busca não rodou' };
  }
  if (!chamadas.some((c) => contemFato(saidaDaChamada(c), fato))) {
    return {
      falha: 'file_search rodou, mas a saída não traz o fato — a busca não achou o documento',
    };
  }
  if (!contemFato(texto, fato)) {
    return { falha: 'file_search trouxe o fato, mas a resposta não o cita' };
  }
  return { ok: true };
}

function vereditoContexto(texto, fato) {
  return contemFato(texto, fato)
    ? { ok: true }
    : { falha: `a resposta não traz o fato do arquivo de contexto ("${texto.slice(0, 80)}")` };
}

/** O `model` salvo na resposta prova QUEM respondeu: a spec que não aplicou
 *  faria o modelo padrão responder, e o verde seria de outro provedor. Sem
 *  `model` não há prova, e sem prova não há verde. */
function conferirModelo(resposta, esperado) {
  if (!esperado) {
    return 'sem modelo esperado — não dá para provar quem respondeu';
  }
  if (resposta?.model == null || resposta.model === '') {
    return 'a resposta foi salva sem model — não dá para provar quem respondeu';
  }
  return resposta.model === esperado
    ? null
    : `o turno foi respondido por '${resposta.model}', não por '${esperado}'`;
}

function corpoJson(r) {
  try {
    return JSON.parse(r.corpo);
  } catch {
    return null;
  }
}

function descreve(r) {
  if (r.erro != null) {
    return r.erro;
  }
  const corpo = corpoJson(r);
  const msg = corpo?.error ?? corpo?.message;
  return `${r.status}${msg ? ` (${String(msg).slice(0, 160)})` : ''}`;
}

const ok2xx = (r) => r.erro == null && r.status >= 200 && r.status < 300;

/** Todos os agentes que a conta vê com o prefixo, página a página. */
async function listarSentinelas(api) {
  const agentes = [];
  let cursor = null;
  for (let pagina = 0; pagina < 10; pagina++) {
    const q = new URLSearchParams({ search: PREFIXO, limit: '100' });
    if (cursor) {
      q.set('cursor', cursor);
    }
    const r = await api('GET', `/api/agents?${q}`);
    const corpo = ok2xx(r) ? corpoJson(r) : null;
    if (!Array.isArray(corpo?.data)) {
      throw new Error(`GET /api/agents respondeu ${descreve(r)}`);
    }
    agentes.push(...corpo.data);
    if (!corpo.has_more || !corpo.after) {
      return agentes;
    }
    cursor = corpo.after;
  }
  throw new Error('GET /api/agents: mais de 10 páginas de sentinelas — algo cria agentes em laço');
}

/** Apaga o agente e, best-effort, os arquivos dele (os vetores vão junto no
 *  DELETE de arquivo). Devolve avisos; a ausência do agente no fim é o que
 *  importa, e um 404 já é isso. */
async function apagarSentinela(api, agente) {
  const avisos = [];
  const exp = await api('GET', `/api/agents/${encodeURIComponent(agente.id)}/expanded`);
  const recursos = ok2xx(exp) ? (corpoJson(exp)?.tool_resources ?? {}) : {};
  const ids = new Set(Object.values(recursos).flatMap((r) => r?.file_ids ?? []));
  const r = await api('DELETE', `/api/agents/${encodeURIComponent(agente.id)}`);
  if (!ok2xx(r) && r.status !== 404) {
    throw new Error(`DELETE do sentinela antigo ${agente.name} respondeu ${descreve(r)}`);
  }
  if (ids.size > 0) {
    const lista = await api('GET', '/api/files');
    const arquivos = ok2xx(lista) ? corpoJson(lista) : null;
    const alvo = Array.isArray(arquivos)
      ? arquivos
          .filter((f) => ids.has(f?.file_id))
          .map((f) => ({ file_id: f.file_id, filepath: f.filepath }))
      : [];
    const d = alvo.length > 0 ? await api('DELETE', '/api/files', { json: { files: alvo } }) : null;
    if (alvo.length !== ids.size || (d && !ok2xx(d))) {
      avisos.push(
        `arquivos do sentinela antigo ${agente.name}: ${alvo.length}/${ids.size} achados` +
          `${d && !ok2xx(d) ? `, DELETE respondeu ${descreve(d)}` : ''} — ficaram na conta de smoke`,
      );
    }
  }
  return avisos;
}

/** O arquivo da fixture pelo id que NÓS geramos: o servidor o devolve como
 *  `temp_file_id` quando troca o `file_id`, e o upload pode ter falhado sem
 *  devolver registro nenhum. */
async function acharArquivo(api, fileId, registro) {
  if (registro?.file_id && registro?.filepath) {
    return { file_id: registro.file_id, filepath: registro.filepath };
  }
  const lista = await api('GET', '/api/files');
  const arquivos = ok2xx(lista) ? corpoJson(lista) : null;
  if (!Array.isArray(arquivos)) {
    return { desconhecido: `GET /api/files respondeu ${descreve(lista)}` };
  }
  const f = arquivos.find((a) => a?.file_id === fileId || a?.temp_file_id === fileId);
  return f ? { file_id: f.file_id, filepath: f.filepath } : null;
}

/** Desfaz uma criação que não terminou: o agente e o arquivo da fixture (com os
 *  vetores, que saem no DELETE do arquivo). Devolve avisos — limpeza que falha
 *  deixa resto na conta de smoke, e isso tem de aparecer no log. */
async function desfazerCriacao(api, agente, fileId, registro) {
  const avisos = [];
  const a = await api('DELETE', `/api/agents/${encodeURIComponent(agente.id)}`);
  if (!ok2xx(a) && a.status !== 404) {
    avisos.push(
      `rollback: DELETE do agente ${agente.id} respondeu ${descreve(a)} — ficou na conta de smoke`,
    );
  }
  const arquivo = await acharArquivo(api, fileId, registro);
  if (arquivo?.desconhecido) {
    avisos.push(`rollback: não deu para procurar o arquivo ${fileId} (${arquivo.desconhecido})`);
  } else if (arquivo) {
    const d = await api('DELETE', '/api/files', { json: { files: [arquivo] } });
    if (!ok2xx(d)) {
      avisos.push(
        `rollback: DELETE do arquivo ${arquivo.file_id} respondeu ${descreve(d)} — ` +
          'ficou na conta de smoke, com os vetores',
      );
    }
  }
  return avisos;
}

/**
 * Cria o agente com a marca de provisão incompleta, sobe a fixture no recurso
 * da capacidade, confere que ela ficou presa a ele (e indexada, no
 * file_search), e só então tira a marca. Qualquer falha desfaz agente e
 * arquivo; os avisos da limpeza vão no erro (`e.avisos`).
 */
async function criarSentinela(api, cap, fixture, agente) {
  const def = CAPACIDADES[cap];
  const r = await api('POST', '/api/agents', {
    json: {
      name: fixture.nome,
      description: DESCRICAO_PROVISORIA,
      instructions: INSTRUCOES,
      provider: agente.provider,
      model: agente.model,
      tools: def.tools,
    },
  });
  const criado = ok2xx(r) ? corpoJson(r) : null;
  if (typeof criado?.id !== 'string') {
    throw new Error(`POST /api/agents respondeu ${descreve(r)}`);
  }
  const fileId = crypto.randomUUID();
  let registro = null;
  try {
    const up = await api('POST', '/api/files', {
      timeoutMs: 120000,
      multipart: {
        antes: { endpoint: agente.provider, endpointType: agente.endpointType },
        arquivo: { nome: `sentinela-${cap}.txt`, conteudo: fixture.conteudo, tipo: 'text/plain' },
        depois: { file_id: fileId, agent_id: criado.id, tool_resource: def.toolResource },
      },
    });
    if (!ok2xx(up)) {
      throw new Error(`upload da fixture respondeu ${descreve(up)}`);
    }
    const { dados, erro } = lerCorpoDoUpload(up.corpo, up.tipo);
    if (erro) {
      throw new Error(`upload da fixture recusado: ${erro.message ?? JSON.stringify(erro)}`);
    }
    registro = dados;
    // O upload devolve 200 com o registro mesmo quando o rag_api não indexou:
    // sem isto o sentinela nasceria cego e a primeira verificação acusaria a
    // busca, não o upload.
    if (def.toolResource === 'file_search' && dados?.embedded !== true) {
      throw new Error('a fixture subiu, mas não foi indexada (embedded != true) — rag_api?');
    }
    const exp = await api('GET', `/api/agents/${encodeURIComponent(criado.id)}/expanded`);
    const ids = (ok2xx(exp) && corpoJson(exp)?.tool_resources?.[def.toolResource]?.file_ids) || [];
    if (!ids.includes(dados?.file_id ?? fileId)) {
      throw new Error(`a fixture subiu, mas não ficou em tool_resources.${def.toolResource}`);
    }
  } catch (e) {
    e.avisos = await desfazerCriacao(api, criado, fileId, registro);
    throw e;
  }
  // Pronto: tira a marca. Falhar aqui não desfaz um sentinela completo — a
  // próxima execução vê o arquivo e corrige a descrição como deriva.
  const avisos = [];
  const p = await api('PATCH', `/api/agents/${encodeURIComponent(criado.id)}`, {
    json: { description: DESCRICAO },
  });
  if (!ok2xx(p)) {
    avisos.push(`sentinela ${fixture.nome} pronto, mas a marca de provisão ficou (${descreve(p)})`);
  }
  return { criado, avisos };
}

/**
 * Provisão idempotente. Sem página: recebe a `api` (a da página em produção,
 * uma falsa na prova). Por capacidade:
 *
 *   - sentinela com o nome atual e o arquivo: reaproveitado; o que derivou
 *     (modelo, instruções, ferramentas, descrição) é corrigido com PATCH;
 *   - com o nome atual, SEM arquivo e com a marca de provisão: provisão
 *     interrompida — apagado e recriado;
 *   - com o nome atual, sem arquivo e sem a marca: FALHA. Era um sentinela
 *     pronto que perdeu os arquivos; recriar apagaria a evidência;
 *   - sem nenhum: criado.
 *
 * Os antigos e duplicados de uma capacidade só saem quando o sentinela dela
 * ficou pronto: sem substituto, o antigo é a última coisa que ainda existe.
 * Devolve `{ agentes: {cap: agente}, falhas: [{cap, msg}], avisos }`.
 */
async function provisionar({ api, userId, capacidades, fixtures, agente }) {
  const resultado = { agentes: {}, falhas: [], avisos: [] };
  const desejados = Object.fromEntries(capacidades.map((c) => [c, fixtures[c].nome]));
  const { manter, apagar } = planejar(await listarSentinelas(api), { userId, desejados });

  for (const cap of capacidades) {
    const def = CAPACIDADES[cap];
    try {
      let atual = manter[cap];
      if (atual) {
        const exp = await api('GET', `/api/agents/${encodeURIComponent(atual.id)}/expanded`);
        const completo = ok2xx(exp) ? corpoJson(exp) : null;
        if (completo == null) {
          throw new Error(`GET do sentinela ${atual.name} respondeu ${descreve(exp)}`);
        }
        const semArquivo =
          (completo.tool_resources?.[def.toolResource]?.file_ids ?? []).length === 0;
        if (semArquivo && completo.description !== DESCRICAO_PROVISORIA) {
          throw new Error(
            `o sentinela ${atual.name} existe mas perdeu os arquivos de ` +
              `tool_resources.${def.toolResource} — regressão de produto; NÃO recriado ` +
              '(recriar apagaria a evidência; apague-o à mão depois de entender a causa)',
          );
        }
        if (semArquivo) {
          resultado.avisos.push(`sentinela ${atual.name}: provisão interrompida — recriado`);
          resultado.avisos.push(...(await apagarSentinela(api, atual)));
          atual = null;
        } else {
          // Ferramenta a MAIS não é deriva: se o servidor acrescentar alguma,
          // exigir igualdade viraria um PATCH (e uma versão do agente) por deploy.
          const ferramentas = new Set(completo.tools ?? []);
          const deriva =
            completo.provider !== agente.provider ||
            completo.model !== agente.model ||
            completo.instructions !== INSTRUCOES ||
            completo.description !== DESCRICAO ||
            !def.tools.every((t) => ferramentas.has(t));
          if (deriva) {
            const p = await api('PATCH', `/api/agents/${encodeURIComponent(atual.id)}`, {
              json: {
                provider: agente.provider,
                model: agente.model,
                instructions: INSTRUCOES,
                description: DESCRICAO,
                tools: def.tools,
              },
            });
            if (!ok2xx(p)) {
              throw new Error(`PATCH do sentinela ${atual.name} respondeu ${descreve(p)}`);
            }
            resultado.avisos.push(`sentinela ${atual.name} atualizado (configuração derivou)`);
          }
          resultado.agentes[cap] = { id: atual.id, nome: atual.name, criado: false };
        }
      }
      if (!atual) {
        const { criado, avisos } = await criarSentinela(api, cap, fixtures[cap], agente);
        resultado.avisos.push(...avisos);
        resultado.agentes[cap] = { id: criado.id, nome: fixtures[cap].nome, criado: true };
      }
    } catch (e) {
      resultado.falhas.push({ cap, msg: e.message });
      resultado.avisos.push(...(e.avisos ?? []));
    }
  }

  for (const { cap, agente: velho } of apagar) {
    if (!resultado.agentes[cap]) {
      resultado.avisos.push(
        `sentinela ${velho.name} mantido: o substituto de ${cap} não ficou pronto`,
      );
      continue;
    }
    try {
      resultado.avisos.push(...(await apagarSentinela(api, velho)));
    } catch (e) {
      resultado.avisos.push(e.message);
    }
  }
  return resultado;
}

/** Os jobs de geração ativos da conta, ou `null` se o servidor não disse. */
async function geracoesAtivas(api) {
  const r = await api('GET', '/api/agents/chat/active', { timeoutMs: 10000 });
  const ids = ok2xx(r) ? corpoJson(r)?.activeJobIds : null;
  return Array.isArray(ids) ? ids : null;
}

async function esperarOcioso(page, api, esperaMs) {
  const ate = Date.now() + esperaMs;
  for (;;) {
    const ids = await geracoesAtivas(api);
    if (ids != null && ids.length === 0) {
      return { ok: true };
    }
    if (Date.now() >= ate) {
      return { ids };
    }
    await page.waitForTimeout(Math.max(0, Math.min(1000, ate - Date.now())));
  }
}

/**
 * A conta de smoke sem geração em andamento, CONFERIDO no servidor. Espera;
 * se não esvaziar, pede a parada de cada job (`POST /api/agents/chat/abort` —
 * a conta é só do smoke, e o concurrency do workflow garante uma run por
 * alvo) e espera de novo. `{ ok }` só com a lista vazia; servidor que não
 * responde a lista também é `{ falha }`: sem prova de ociosidade não se envia.
 */
async function garantirOcioso(page, api, esperaMs) {
  const antes = await esperarOcioso(page, api, esperaMs);
  if (antes.ok) {
    return antes;
  }
  for (const id of antes.ids ?? []) {
    await api('POST', '/api/agents/chat/abort', { json: { conversationId: id } });
  }
  const depois = await esperarOcioso(page, api, esperaMs);
  if (depois.ok) {
    return { ok: true, parou: antes.ids ?? [] };
  }
  return {
    falha: depois.ids
      ? `geração ainda em andamento na conta de smoke (${depois.ids.join(', ')}) depois do pedido de parada`
      : 'não deu para confirmar que a conta de smoke está ociosa (GET /api/agents/chat/active falhou)',
  };
}

/**
 * UM turno pela UI: confere que a conta está ociosa, abre `/c/new?<consulta>`
 * (`agent_id=` ou `spec=`), espera a SPA consumir a consulta, digita, envia, e
 * espera o turno fechar NO SERVIDOR — vigiando a tela pela assinatura de erro
 * de request, para falhar cedo. Não usa `prompt=&submit=true`: aquele caminho
 * some quando o tenant desliga `autoSubmitFromUrl`, e digitar é o que o
 * usuário faz.
 *
 * Turno que não fechou (prazo, rota que não apareceu, envio que quebrou no
 * meio) pode estar gerando: antes de voltar, pede a parada e confere. Se a
 * conta não ficou ociosa — antes ou depois —, volta `{ encerrar: true }`, e
 * quem chama não manda mais nada.
 */
async function conversar(
  page,
  api,
  { urlAlvo, consulta, pergunta, prazoMs, timeoutMs, ociosoMs = OCIOSO_MS },
) {
  const pronto = await garantirOcioso(page, api, ociosoMs);
  if (!pronto.ok) {
    return { falha: pronto.falha, encerrar: true };
  }
  let enviado = false;
  let conversaId = null;
  let turno;
  try {
    await page.goto(`${urlAlvo}/c/new?${consulta}`, {
      waitUntil: 'domcontentloaded',
      timeout: timeoutMs,
    });
    await page.waitForSelector('#prompt-textarea', { timeout: timeoutMs });
    // useQueryParams limpa a consulta da URL depois de aplicá-la (ou de
    // desistir dela — quem prova que aplicou é o `model` salvo, conferido por
    // quem chama).
    await page.waitForFunction(() => !/[?&](agent_id|spec)=/.test(window.location.search), null, {
      timeout: timeoutMs,
    });
    await page.waitForTimeout(1000);
    await page.fill('#prompt-textarea', pergunta);
    await page.waitForSelector('[data-testid="send-button"]:not([disabled])', {
      timeout: timeoutMs,
    });
    enviado = true;
    await page.click('[data-testid="send-button"]');
    conversaId = await idDaConversa(page, ROTA_MS);
    turno =
      conversaId == null
        ? { falha: 'a rota /c/<uuid> não apareceu depois do envio', aberto: true }
        : await esperarTurno(page, api, conversaId, prazoMs);
  } catch (e) {
    const causa = e.message.split('\n')[0];
    if (!enviado) {
      return { falha: `a UI não levou a pergunta até o envio — ${causa}` };
    }
    turno = { falha: `a UI quebrou depois do envio — ${causa}`, aberto: true };
  }
  if (turno.aberto) {
    const parado = await garantirOcioso(page, api, ociosoMs);
    if (!parado.ok) {
      return { conversaId, falha: `${turno.falha}; ${parado.falha}`, encerrar: true };
    }
  }
  return { conversaId, ...turno };
}

/** Espera o turno salvo fechar, ou a tela mostrar a assinatura de erro de
 *  request. `aberto` marca o que pode ainda estar gerando. */
async function esperarTurno(page, api, conversaId, prazoMs) {
  const ate = Date.now() + prazoMs;
  let turno = { pendente: 'nenhuma leitura de /api/messages ainda' };
  while (Date.now() < ate) {
    const tela = await page.evaluate(() => document.body.innerText || '');
    const assinatura = tela.match(ASSINATURA_ERRO_REQUEST);
    if (assinatura) {
      return {
        falha: `o turno virou erro de request na tela — "${assinatura[0]}"`,
        erro: assinatura[0],
        aberto: true,
      };
    }
    const leitura = await api('GET', `/api/messages/${encodeURIComponent(conversaId)}`, {
      timeoutMs: Math.max(1, Math.min(10000, ate - Date.now())),
    });
    const lida = mensagensDaLeitura(leitura);
    if (lida.mensagens) {
      const usuario = lida.mensagens.find((m) => m?.isCreatedByUser === true);
      turno = usuario
        ? vereditoDaResposta(lida.mensagens, usuario)
        : { pendente: 'a mensagem do usuário ainda não foi salva' };
    } else {
      turno = lida;
    }
    if (!turno.pendente) {
      return turno;
    }
    await page.waitForTimeout(Math.max(0, Math.min(2000, ate - Date.now())));
  }
  return { falha: `o turno não fechou em ${prazoMs / 1000}s — ${turno.pendente}`, aberto: true };
}

/** Best-effort, como na passagem 4: a conversa de teste não precisa ficar no
 *  histórico da conta. */
async function apagarConversa(api, conversaId) {
  if (!conversaId) {
    return null;
  }
  const r = await api('DELETE', '/api/convos', { json: { arg: { conversationId: conversaId } } });
  return ok2xx(r) ? null : `limpeza da conversa ${conversaId} respondeu ${descreve(r)}`;
}

/** O fato aparece na TELA: é a única asserção que passa pela renderização. */
async function fatoNaTela(page, fato, prazoMs = 10000) {
  const ate = Date.now() + prazoMs;
  for (;;) {
    const texto = await page.evaluate(() => document.body.innerText || '');
    if (contemFato(texto, fato)) {
      return true;
    }
    if (Date.now() >= ate) {
      return false;
    }
    await page.waitForTimeout(500);
  }
}

/** Mensagem de falha de turno com rótulo. */
function rotular(alvo, turno) {
  const rotulo = turno.erro != null ? classificarFalha(turno.erro) : 'produto';
  return `sentinela ${alvo} [${rotulo}]: ${turno.falha}`;
}

/** O veredito de um turno fechado do sentinela: quem respondeu, e o fato. */
function vereditoDaCapacidade(cap, turno, agenteId) {
  const quem = conferirModelo(turno.resposta, agenteId);
  if (quem) {
    return { falha: quem };
  }
  const { fato } = CAPACIDADES[cap];
  return cap === 'file_search'
    ? vereditoFileSearch(turno.resposta, turno.texto, fato)
    : vereditoContexto(turno.texto, fato);
}

/**
 * Uma capacidade: até 2 tentativas, cada uma em conversa nova, cada uma só se
 * couber no orçamento. Devolve `{ ok }` ou `{ erro }`, e `encerrar` quando a
 * conta ficou com geração em andamento.
 */
async function verificarCapacidade(page, api, cap, agenteSentinela, ctx) {
  const def = CAPACIDADES[cap];
  const prazoMs = ctx.prazoTurnoMs ?? def.prazoMs;
  const avisos = [];
  let ultima = null;
  for (let tentativa = 1; tentativa <= 2; tentativa++) {
    if (!ctx.cabe(prazoMs)) {
      const motivo = 'não perguntado — o orçamento da passagem não cobre mais um turno';
      ultima = ultima
        ? { ...ultima, falha: `${ultima.falha} (retry ${motivo})` }
        : { falha: motivo };
      break;
    }
    const turno = await conversar(page, api, {
      ...ctx,
      consulta: new URLSearchParams({ agent_id: agenteSentinela.id }).toString(),
      pergunta: def.pergunta,
      prazoMs,
    });
    let veredito = turno.ok ? vereditoDaCapacidade(cap, turno, agenteSentinela.id) : turno;
    if (veredito.ok && cap === 'file_search' && !(await fatoNaTela(page, def.fato))) {
      veredito = { falha: 'o servidor tem o fato, mas a tela não o mostra' };
    }
    const limpeza = await apagarConversa(api, turno.conversaId);
    if (limpeza) {
      avisos.push(limpeza);
    }
    if (veredito.ok) {
      if (tentativa > 1) {
        avisos.push(`sentinela ${cap}: passou na 2ª tentativa (1ª: ${ultima.falha})`);
      }
      return { ok: true, avisos };
    }
    ultima = veredito;
    if (turno.encerrar) {
      return { erro: rotular(cap, ultima), avisos, encerrar: true };
    }
    // Turno que nem fechou não se repete: o retry existe para o
    // não-determinismo do modelo, não para esperar mais 4 min por um alvo
    // quebrado. Erro de provedor também não: repetir é o que o operador faz.
    if (turno.falha && !turno.erro) {
      break;
    }
    if (turno.erro != null && classificarFalha(turno.erro) === 'provedor') {
      break;
    }
  }
  return { erro: rotular(cap, ultima), avisos };
}

/**
 * A passagem inteira, sobre uma página JÁ logada. Devolve `{ erros, avisos,
 * conferidos }`; quem chama decide o código de saída. `prazos` só existe para
 * a prova encurtar os relógios (`orcamento`, `turno`, `ocioso`).
 */
async function executarSentinelas({
  page,
  api,
  urlAlvo,
  manifesto,
  timeoutMs,
  log = () => {},
  prazos = {},
}) {
  const erros = [];
  const avisos = [];
  const conferidos = [];
  const ociosoMs = prazos.ocioso ?? OCIOSO_MS;
  const fim = Date.now() + (prazos.orcamento ?? ORCAMENTO_MS);
  const ctx = {
    urlAlvo,
    timeoutMs,
    ociosoMs,
    prazoTurnoMs: prazos.turno,
    cabe: (prazoMs) => Date.now() + custoDaPergunta(prazoMs, timeoutMs, ociosoMs) <= fim,
  };
  // Depois de um `encerrar`, nada mais é enviado: as perguntas que faltam
  // viram um erro só, que diz por quê.
  let encerrada = null;
  const pular = (alvo) => erros.push(`sentinela ${alvo}: não perguntado — ${encerrada}`);

  const [eu, config, endpoints] = await Promise.all([
    api('GET', '/api/user'),
    api('GET', '/api/config'),
    api('GET', '/api/endpoints'),
  ]);
  const userId = ok2xx(eu) ? (corpoJson(eu)?.id ?? corpoJson(eu)?._id) : null;
  const modelSpecs = ok2xx(config) ? corpoJson(config)?.modelSpecs : null;
  const catalogo = modelSpecs?.list;
  const mapaEndpoints = (ok2xx(endpoints) && corpoJson(endpoints)) || {};
  if (!userId) {
    erros.push(`sentinelas: GET /api/user respondeu ${descreve(eu)} — sem identidade da conta`);
    return { erros, avisos, conferidos };
  }
  if (!Array.isArray(catalogo)) {
    erros.push(`sentinelas: o alvo não expõe modelSpecs em /api/config (${descreve(config)})`);
    return { erros, avisos, conferidos };
  }
  const specs = new Map(catalogo.map((sp) => [sp?.name, sp]));
  // Só spec com modelo de provedor no preset prova alguma coisa: sem
  // `preset.model` não há como conferir quem respondeu, e uma spec de agente
  // responde pelo agente, não pelo provedor. É erro do manifesto, não pergunta.
  const perguntaveis = [];
  for (const nome of manifesto.specs) {
    const preset = specs.get(nome)?.preset;
    if (!specs.has(nome)) {
      erros.push(`sentinela modelo ${nome} [produto]: a spec não está no catálogo do alvo`);
    } else if (!preset?.endpoint || !preset.model || preset.endpoint === 'agents') {
      erros.push(
        `sentinelas: a spec '${nome}' do manifesto não tem endpoint/model de provedor no ` +
          'preset — não dá para provar quem respondeu; não perguntada',
      );
    } else {
      perguntaveis.push(nome);
    }
  }

  if (manifesto.capacidades.length > 0 && modelSpecs.enforce === true) {
    // buildEndpointOption recusa ("No model spec selected") todo turno sem
    // spec, e um agente da conta não é spec: perguntar só fabricaria um
    // vermelho de "produto". É configuração do manifesto, e é dita como tal.
    erros.push(
      'sentinelas: o alvo tem modelSpecs.enforce=true, que recusa agentes fora do catálogo — ' +
        'declare "capacidades": [] no manifesto deste tenant',
    );
  } else if (manifesto.capacidades.length > 0 && !perguntaveis.includes(manifesto.agente)) {
    erros.push(
      `sentinelas: a spec '${manifesto.agente}' não serve para mover os agentes ` +
        '(fora do catálogo, ou sem endpoint/model de provedor no preset)',
    );
  } else if (manifesto.capacidades.length > 0) {
    const preset = specs.get(manifesto.agente).preset;
    const agente = {
      provider: preset.endpoint,
      model: preset.model,
      endpointType: mapaEndpoints[preset.endpoint]?.type ?? '',
    };
    const fixtures = carregarFixtures(manifesto.capacidades);
    const prov = await provisionar({
      api,
      userId,
      capacidades: manifesto.capacidades,
      fixtures,
      agente,
    });
    avisos.push(...prov.avisos);
    for (const { cap, msg } of prov.falhas) {
      erros.push(`sentinela ${cap} [produto]: provisão falhou — ${msg}`);
    }
    for (const cap of manifesto.capacidades) {
      const sentinela = prov.agentes[cap];
      if (!sentinela) {
        continue;
      }
      if (encerrada) {
        pular(cap);
        continue;
      }
      log(`sentinela ${cap}: ${sentinela.criado ? 'criado' : 'existente'} ${sentinela.nome}`);
      const v = await verificarCapacidade(page, api, cap, sentinela, ctx);
      avisos.push(...v.avisos);
      if (v.ok) {
        conferidos.push(cap);
      } else {
        erros.push(v.erro);
      }
      if (v.encerrar) {
        encerrada = 'a passagem foi encerrada com geração em andamento na conta de smoke';
      }
    }
  }

  for (const nome of perguntaveis) {
    if (encerrada) {
      pular(`modelo ${nome}`);
      continue;
    }
    if (!ctx.cabe(prazos.turno ?? PRAZO_MODELO_MS)) {
      erros.push(
        `sentinela modelo ${nome}: não perguntado — o orçamento de ` +
          `${(prazos.orcamento ?? ORCAMENTO_MS) / 60000} min da passagem não cobre mais um turno`,
      );
      continue;
    }
    const turno = await conversar(page, api, {
      ...ctx,
      consulta: new URLSearchParams({ spec: nome }).toString(),
      pergunta: PERGUNTA_MODELO,
      prazoMs: prazos.turno ?? PRAZO_MODELO_MS,
    });
    const limpeza = await apagarConversa(api, turno.conversaId);
    if (limpeza) {
      avisos.push(limpeza);
    }
    const quem = turno.ok ? conferirModelo(turno.resposta, specs.get(nome).preset.model) : null;
    if (turno.ok && !quem) {
      conferidos.push(`modelo ${nome}`);
      log(`sentinela modelo ${nome}: ok`);
    } else {
      erros.push(rotular(`modelo ${nome}`, quem ? { falha: quem } : turno));
    }
    if (turno.encerrar) {
      encerrada = 'a passagem foi encerrada com geração em andamento na conta de smoke';
    }
  }
  return { erros, avisos, conferidos };
}

module.exports = {
  PREFIXO,
  DESCRICAO,
  DESCRICAO_PROVISORIA,
  INSTRUCOES,
  CAPACIDADES,
  MAX_SPECS,
  ORCAMENTO_MS,
  OCIOSO_MS,
  PERGUNTA_MODELO,
  PRAZO_MODELO_MS,
  custoDaPergunta,
  normalizar,
  contemFato,
  hash8,
  nomeDoSentinela,
  carregarFixtures,
  lerManifesto,
  planejar,
  classificarFalha,
  vereditoFileSearch,
  vereditoContexto,
  conferirModelo,
  conversar,
  provisionar,
  executarSentinelas,
};
