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
 *   - mensagens SEMPRE em série, e a conta nunca acima do limite da frota (2
 *     simultâneas por usuário; cada violação soma para o ban). O grupo de
 *     concurrency do workflow põe TODAS as runs de um alvo em fila, então a
 *     conta só gera o que esta passagem mandou; ainda assim, antes de cada
 *     envio a conta tem de estar sem geração NO SERVIDOR
 *     (`GET /api/agents/chat/active`), porque um turno que estoura o prazo
 *     segue gerando. Só se para o que a passagem criou e identificou pela
 *     rota; o resto é espera, e depois falha — a passagem termina vermelha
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
 * é a de provisão comprovadamente interrompida (ver MARCA_PROVISORIA).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  sondarAte,
  idDaConversa,
  lerCorpoDoUpload,
  vereditoDaResposta,
  mensagensDaLeitura,
  ASSINATURA_ERRO_REQUEST,
} = require('./smoke.cjs');

const PREFIXO = 'zz-sentinela-';
const DESCRICAO = 'teste automático Capybara Labs — não usar';
// A marca de provisão incompleta: o agente nasce com ela e só a perde depois de
// o arquivo ser conferido (vinculado e, no file_search, indexado). COM a marca,
// o agente nunca é adotado — tenha arquivo ou não, nada nele foi conferido —:
// é apagado com os arquivos e recriado. SEM a marca e sem arquivo é um
// sentinela pronto que perdeu os arquivos — a regressão que ele existe para
// pegar, e por isso vermelho.
// A marca carrega o id do arquivo que a provisão gerou: se ela parar entre o
// upload e o vínculo, o arquivo órfão ainda é achável e apagável depois.
const MARCA_PROVISORIA = `${DESCRICAO} (provisão em andamento`;
const descricaoProvisoria = (fileId) => `${MARCA_PROVISORIA}: ${fileId})`;
const temMarca = (agente) => String(agente?.description ?? '').startsWith(MARCA_PROVISORIA);
const fileIdDaMarca = (agente) =>
  String(agente?.description ?? '').match(/provisão em andamento: ([0-9a-f-]{36})\)/)?.[1] ?? null;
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
    // Sem busca nem reindexação: o texto vai no prompt.
    prazoMs: 90000,
  },
};

const PERGUNTA_MODELO = 'Teste automático da Capybara Labs: responda apenas com a palavra OK.';
// O modelo responde "OK": um minuto é folga de sobra, e o teto da passagem
// conta com ele.
const PRAZO_MODELO_MS = 60000;
// Um por provedor, o mais barato de cada. O teto é o que torna o orçamento
// abaixo honesto: cada spec custa um turno, e dois com o retry.
const MAX_SPECS = 3;

/**
 * Tempo da passagem, do fim do login ao último turno. Cada etapa — a provisão
 * de uma capacidade, cada tentativa de pergunta, cada limpeza de agente
 * antigo — só COMEÇA se o pior caso dela cabe no que resta; a que não cabe
 * vira erro sem rodar. É o que dá um teto ao job, em vez de uma soma de prazos
 * que cresce com o manifesto: o timeout-minutes do workflow e o run_budget do
 * smoke-gate.sh (labschat-ansible) se calculam a partir daqui. A maior etapa
 * (uma tentativa de file_search, ~6,5 min no pior caso) cabe; o caminho
 * comum inteiro leva uns 2 min.
 */
const ORCAMENTO_MS = 8 * 60 * 1000;

/**
 * Cada espera da passagem, explícita. O pior caso de cada etapa é a soma
 * destes números, e só vale porque nenhuma espera passa do seu: as sondagens
 * vão por `sondarAte`, e toda ação e chamada à API leva timeout.
 */
const TEMPOS = {
  // cada espera da UI num turno (goto, composer, consulta consumida, fill,
  // botão, clique): a SPA já está quente, o login da passagem a carregou
  ui: 12000,
  // a conta sem geração em andamento, antes e depois do pedido de parada
  ocioso: 10000,
  // um POST /api/agents/chat/abort
  aborto: 5000,
  // a rota /c/<uuid> aparecer depois do envio
  rota: 10000,
  // a pausa para a SPA assentar a conversa antes de digitar
  pausa: 1000,
  // o DELETE da conversa de teste
  apagar: 5000,
  // o fato aparecer nas mensagens (só file_search)
  tela: 5000,
  // uma chamada qualquer da provisão, e o upload (texto curto)
  api: 10000,
  upload: 60000,
};
// Paradas por conferência: cada turno gera um job só, e a conferência só para
// os da própria passagem. Mais que isto é estado que a passagem não sabe
// explicar, e ela desiste em vez de sair parando.
const LIMITE_PARADAS = 2;
// Páginas da listagem de sentinelas (100 por página).
const MAX_PAGINAS = 3;

/** Uma conferência de vez: espera, para os próprios, espera de novo. */
const custoDaVez = (t) => 2 * t.ocioso + LIMITE_PARADAS * t.aborto;

/**
 * O pior caso de UMA tentativa de pergunta, a partir de `TEMPOS` e do prazo do
 * turno: a vez da conta antes, as seis esperas da UI até o envio, a pausa, a
 * rota, o turno, a vez depois de um turno que não fechou, a tela e a limpeza.
 */
function custoDaPergunta(prazoMs, t = TEMPOS) {
  return 2 * custoDaVez(t) + 6 * t.ui + t.pausa + t.rota + prazoMs + t.tela + t.apagar;
}

/** Apagar um sentinela: expandir, DELETE do agente, listar e apagar arquivos. */
const custoDeApagar = (t = TEMPOS) => 4 * t.api;

/**
 * O pior caso de provisionar UMA capacidade: até 3 candidatos apagados (os
 * marcados) ou expandidos, a criação (POST, upload, conferência, PATCH da
 * marca) e o rollback de uma criação que falhou.
 */
const custoDaProvisao = (t = TEMPOS) =>
  3 * custoDeApagar(t) + 6 * t.api + t.upload + custoDeApagar(t);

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
 * Decide, sobre a lista de agentes que a conta vê, o que é candidato a ficar e
 * o que é antigo.
 *
 * Só olha agentes DA PRÓPRIA conta: um agente de outro autor com o mesmo nome
 * (compartilhado, público) nunca é reaproveitado nem apagado. Por capacidade:
 *
 *   - `candidatos[cap]`: os que têm o nome atual, SEM a marca de provisão
 *     primeiro e, entre iguais, o mais novo primeiro. Quem decide qual fica é
 *     `provisionar`, que vê os arquivos (a listagem não os traz) e prefere o
 *     completo — sem marca e com arquivo — ao mais novo;
 *   - `antigos`: os de hash antigo, que só saem depois de o substituto daquela
 *     capacidade estar pronto.
 *
 * Prefixo de capacidade fora do manifesto é deixado em paz — outra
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
  const candidatos = {};
  const antigos = [];
  for (const [cap, nome] of Object.entries(desejados)) {
    candidatos[cap] = meus
      .filter((a) => a.name === nome)
      .sort(
        (a, b) =>
          Number(temMarca(a)) - Number(temMarca(b)) ||
          String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')),
      );
    antigos.push(
      ...meus
        .filter((a) => a.name.startsWith(`${PREFIXO}${cap}-`) && a.name !== nome)
        .map((agente) => ({ cap, agente })),
    );
  }
  return { candidatos, antigos };
}

/**
 * Rótulo da falha de um turno. "provedor" é o que o deploy não causou — limite
 * de taxa, 5xx, stream que o provedor fechou — e o operador roda de novo;
 * "produto" é o resto, e é o que o gate existe para pegar. Não há bypass: o
 * rótulo só diz onde olhar.
 *
 * Só por evidência de PROVEDOR: o status do erro estruturado (o app grava o
 * erro como JSON com `type`/`status`), um status declarado como tal no texto
 * ("status 503", "HTTP/1.1 502") ou mensagem conhecida de provedor. Número solto
 * não conta — "500 tokens" numa resposta de erro do app não é um 500.
 */
const TIPOS_DE_PROVEDOR = [
  'model_rate_limit',
  'upstream_model_error',
  'model_stream_closed',
  'model_stream_stalled',
];
const MENSAGEM_DE_PROVEDOR =
  /rate.?limit(ed)?\b|too many requests|overloaded|service unavailable|bad gateway|gateway time-?out|internal server error|ECONNRESET|ETIMEDOUT/i;
const STATUS_DECLARADO =
  /\b(?:status(?:\s*code)?|http(?:\/\d(?:\.\d)?)?|error code)\s*[:=]?\s*(\d{3})\b/i;
const statusDeProvedor = (n) => n === 429 || (n >= 500 && n <= 599);

function classificarFalha(detalhe) {
  const texto = String(detalhe ?? '');
  let erro = null;
  try {
    erro = JSON.parse(texto);
  } catch {
    // texto livre: segue para as outras evidências
  }
  if (erro != null && typeof erro === 'object') {
    const status = Number(erro.status ?? erro.statusCode ?? erro.code);
    if (statusDeProvedor(status) || TIPOS_DE_PROVEDOR.includes(erro.type)) {
      return 'provedor';
    }
  }
  const declarado = texto.match(STATUS_DECLARADO);
  if (declarado && statusDeProvedor(Number(declarado[1]))) {
    return 'provedor';
  }
  return MENSAGEM_DE_PROVEDOR.test(texto) || TIPOS_DE_PROVEDOR.some((x) => texto.includes(x))
    ? 'provedor'
    : 'produto';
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
async function listarSentinelas(api, t = TEMPOS) {
  const agentes = [];
  let cursor = null;
  for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
    const q = new URLSearchParams({ search: PREFIXO, limit: '100' });
    if (cursor) {
      q.set('cursor', cursor);
    }
    const r = await api('GET', `/api/agents?${q}`, { timeoutMs: t.api });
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
  throw new Error(
    `GET /api/agents: mais de ${MAX_PAGINAS} páginas de sentinelas — algo cria agentes em laço`,
  );
}

/**
 * Os arquivos da conta, listados UMA vez por provisão: `obter()` faz o GET na
 * primeira chamada e devolve o mesmo resultado depois. `esquecer()` é para
 * quem acabou de criar arquivo (o rollback) e precisa da lista atual.
 */
function arquivosDaConta(api, t) {
  let lista = null;
  return {
    obter: () => {
      lista ??= api('GET', '/api/files', { timeoutMs: t.api }).then((r) => {
        const corpo = ok2xx(r) ? corpoJson(r) : null;
        return Array.isArray(corpo) ? { arquivos: corpo } : { erro: descreve(r) };
      });
      return lista;
    },
    esquecer: () => {
      lista = null;
    },
  };
}

/**
 * Apaga um sentinela e os arquivos dele: os de `tool_resources` e o que a
 * provisão gerou (`fileIdGerado`, ou o da marca na descrição), que fica órfão
 * quando ela para entre o upload e o vínculo. Os vetores saem no DELETE do
 * arquivo. `completo` é o expanded que quem chama já tem (sem ele, um GET).
 *
 * Se o DELETE do AGENTE falha, os arquivos ficam: apagá-los deixaria um
 * sentinela sem arquivo, e um sentinela pronto sem arquivo é o vermelho
 * "perdeu os arquivos" — a limpeza fabricaria a regressão. Nunca lança:
 * `{ apagou, avisos }`.
 */
async function apagarSentinela(
  api,
  agente,
  { completo = null, arquivos, fileIdGerado = null, registro = null, t = TEMPOS },
) {
  const avisos = [];
  const nome = agente.name ?? agente.id;
  const id = encodeURIComponent(agente.id);
  let detalhe = completo;
  if (detalhe == null) {
    const exp = await api('GET', `/api/agents/${id}/expanded`, { timeoutMs: t.api });
    detalhe = ok2xx(exp) ? corpoJson(exp) : null;
  }
  const r = await api('DELETE', `/api/agents/${id}`, { timeoutMs: t.api });
  const apagou = ok2xx(r) || r.status === 404;
  if (!apagou) {
    avisos.push(
      `DELETE do sentinela ${nome} respondeu ${descreve(r)} — os arquivos dele ficaram, ` +
        'para a limpeza não deixar um sentinela sem arquivo',
    );
    return { apagou, avisos };
  }
  const ids = new Set(
    Object.values(detalhe?.tool_resources ?? {}).flatMap((x) => x?.file_ids ?? []),
  );
  if (registro?.file_id) {
    ids.add(registro.file_id);
  }
  const gerado = fileIdGerado ?? fileIdDaMarca(detalhe) ?? fileIdDaMarca(agente);
  if (ids.size === 0 && !gerado) {
    return { apagou, avisos };
  }
  const lista = await arquivos.obter();
  if (lista.erro) {
    avisos.push(
      `arquivos do sentinela ${nome}: GET /api/files respondeu ${lista.erro} — podem ter ` +
        'ficado na conta de smoke',
    );
    return { apagou, avisos };
  }
  const alvo = lista.arquivos
    .filter(
      (f) =>
        ids.has(f?.file_id) || (gerado && (f?.file_id === gerado || f?.temp_file_id === gerado)),
    )
    .map((f) => ({ file_id: f.file_id, filepath: f.filepath }));
  const faltam = [...ids].filter((x) => !alvo.some((f) => f.file_id === x));
  if (alvo.length > 0) {
    const d = await api('DELETE', '/api/files', { json: { files: alvo }, timeoutMs: t.api });
    if (!ok2xx(d)) {
      avisos.push(
        `DELETE dos arquivos do sentinela ${nome} respondeu ${descreve(d)} — ` +
          'ficaram na conta de smoke, com os vetores',
      );
    }
  }
  if (faltam.length > 0) {
    avisos.push(`arquivos do sentinela ${nome} não achados para apagar: ${faltam.join(', ')}`);
  }
  return { apagou, avisos };
}

/**
 * Cria o agente com a marca de provisão (que leva o id do arquivo), sobe a
 * fixture no recurso da capacidade, confere que ela ficou presa a ele (e
 * indexada, no file_search), e só então tira a marca. Qualquer falha antes
 * disso apaga agente e arquivo; os avisos da limpeza vão no erro (`e.avisos`).
 */
async function criarSentinela(api, cap, fixture, agente, { arquivos, t = TEMPOS }) {
  const def = CAPACIDADES[cap];
  const fileId = crypto.randomUUID();
  const r = await api('POST', '/api/agents', {
    timeoutMs: t.api,
    json: {
      name: fixture.nome,
      description: descricaoProvisoria(fileId),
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
  let registro = null;
  let expandido = null;
  try {
    const up = await api('POST', '/api/files', {
      timeoutMs: t.upload,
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
    const exp = await api('GET', `/api/agents/${encodeURIComponent(criado.id)}/expanded`, {
      timeoutMs: t.api,
    });
    expandido = ok2xx(exp) ? corpoJson(exp) : null;
    const ids = expandido?.tool_resources?.[def.toolResource]?.file_ids ?? [];
    if (!ids.includes(dados?.file_id ?? fileId)) {
      throw new Error(`a fixture subiu, mas não ficou em tool_resources.${def.toolResource}`);
    }
  } catch (e) {
    // A lista em cache é de antes do upload: o arquivo novo não está nela.
    arquivos.esquecer();
    const desfeito = await apagarSentinela(api, criado, {
      completo: expandido,
      arquivos,
      fileIdGerado: fileId,
      registro,
      t,
    });
    e.avisos = desfeito.avisos.map((a) => `rollback: ${a}`);
    throw e;
  }
  // Pronto: tira a marca. Falhar aqui não condena o sentinela, mas também não
  // o deixa ser adotado: a próxima execução vê a marca, apaga e recria.
  const avisos = [];
  const p = await api('PATCH', `/api/agents/${encodeURIComponent(criado.id)}`, {
    timeoutMs: t.api,
    json: { description: DESCRICAO },
  });
  if (!ok2xx(p)) {
    avisos.push(
      `sentinela ${fixture.nome} conferido, mas a marca de provisão ficou (${descreve(p)}) — ` +
        'será recriado na próxima execução',
    );
  }
  return { criado, avisos };
}

/**
 * Provisão idempotente. Sem página: recebe a `api` (a da página em produção,
 * uma falsa na prova). Por capacidade, sobre os candidatos de `planejar`:
 *
 *   - COM a marca de provisão: nunca adotado. Nada nele foi conferido — nem
 *     vínculo, nem indexação —, então é apagado com os arquivos (inclusive o
 *     órfão da marca) e a capacidade é recriada;
 *   - sem a marca e com o arquivo: o primeiro destes é adotado; o que derivou
 *     (modelo, instruções, ferramentas, descrição) é corrigido com PATCH;
 *   - sem a marca e SEM arquivo, sem nenhum completo ao lado: FALHA. Era um
 *     sentinela pronto que perdeu os arquivos; recriar apagaria a evidência;
 *   - nenhum: criado.
 *
 * Duplicados e antigos de uma capacidade só saem quando o sentinela dela ficou
 * pronto: sem substituto, o antigo é a última coisa que ainda existe. Cada
 * agente é expandido uma vez, e /api/files é listado uma vez. Cada etapa só
 * começa se `cabe` o pior caso dela no orçamento.
 * Devolve `{ agentes: {cap: agente}, falhas: [{cap, msg}], avisos }`.
 */
async function provisionar({
  api,
  userId,
  capacidades,
  fixtures,
  agente,
  cabe = () => true,
  t = TEMPOS,
}) {
  const resultado = { agentes: {}, falhas: [], avisos: [] };
  const desejados = Object.fromEntries(capacidades.map((c) => [c, fixtures[c].nome]));
  const { candidatos, antigos } = planejar(await listarSentinelas(api, t), {
    userId,
    desejados,
  });
  const arquivos = arquivosDaConta(api, t);
  const sobras = antigos.map((x) => ({ ...x, completo: null }));

  for (const cap of capacidades) {
    const def = CAPACIDADES[cap];
    if (!cabe(custoDaProvisao(t))) {
      resultado.falhas.push({ cap, msg: 'não provisionado — o orçamento da passagem acabou' });
      continue;
    }
    try {
      const todos = candidatos[cap];
      if (todos.length > 3) {
        throw new Error(
          `${todos.length} sentinelas com o nome ${fixtures[cap].nome} — algo cria agentes em laço`,
        );
      }
      for (const marcado of todos.filter(temMarca)) {
        const { apagou, avisos } = await apagarSentinela(api, marcado, { arquivos, t });
        resultado.avisos.push(`sentinela ${marcado.name}: provisão não conferida — apagado`);
        resultado.avisos.push(...avisos);
        if (!apagou) {
          throw new Error(`não consegui apagar o sentinela não conferido ${marcado.name}`);
        }
      }
      const prontos = [];
      let escolhido = null;
      for (const c of todos.filter((a) => !temMarca(a))) {
        const exp = await api('GET', `/api/agents/${encodeURIComponent(c.id)}/expanded`, {
          timeoutMs: t.api,
        });
        const completo = ok2xx(exp) ? corpoJson(exp) : null;
        if (completo == null) {
          throw new Error(`GET do sentinela ${c.name} respondeu ${descreve(exp)}`);
        }
        prontos.push(completo);
        if (
          !escolhido &&
          (completo.tool_resources?.[def.toolResource]?.file_ids ?? []).length > 0
        ) {
          escolhido = completo;
        }
      }
      if (!escolhido && prontos.length > 0) {
        throw new Error(
          `o sentinela ${prontos[0].name} existe mas perdeu os arquivos de ` +
            `tool_resources.${def.toolResource} — regressão de produto; NÃO recriado ` +
            '(recriar apagaria a evidência; apague-o à mão depois de entender a causa)',
        );
      }
      if (escolhido) {
        sobras.push(
          ...prontos
            .filter((a) => a.id !== escolhido.id)
            .map((a) => ({ cap, agente: a, completo: a })),
        );
        // Ferramenta a MAIS não é deriva: se o servidor acrescentar alguma,
        // exigir igualdade viraria um PATCH (e uma versão do agente) por deploy.
        const ferramentas = new Set(escolhido.tools ?? []);
        const deriva =
          escolhido.provider !== agente.provider ||
          escolhido.model !== agente.model ||
          escolhido.instructions !== INSTRUCOES ||
          escolhido.description !== DESCRICAO ||
          !def.tools.every((x) => ferramentas.has(x));
        if (deriva) {
          const p = await api('PATCH', `/api/agents/${encodeURIComponent(escolhido.id)}`, {
            timeoutMs: t.api,
            json: {
              provider: agente.provider,
              model: agente.model,
              instructions: INSTRUCOES,
              description: DESCRICAO,
              tools: def.tools,
            },
          });
          if (!ok2xx(p)) {
            throw new Error(`PATCH do sentinela ${escolhido.name} respondeu ${descreve(p)}`);
          }
          resultado.avisos.push(`sentinela ${escolhido.name} atualizado (configuração derivou)`);
        }
        resultado.agentes[cap] = { id: escolhido.id, nome: escolhido.name, criado: false };
      } else {
        const { criado, avisos } = await criarSentinela(api, cap, fixtures[cap], agente, {
          arquivos,
          t,
        });
        resultado.avisos.push(...avisos);
        resultado.agentes[cap] = { id: criado.id, nome: fixtures[cap].nome, criado: true };
      }
    } catch (e) {
      resultado.falhas.push({ cap, msg: e.message });
      resultado.avisos.push(...(e.avisos ?? []));
    }
  }

  for (const { cap, agente: velho, completo } of sobras) {
    if (!resultado.agentes[cap]) {
      resultado.avisos.push(
        `sentinela ${velho.name} mantido: o substituto de ${cap} não ficou pronto`,
      );
      continue;
    }
    if (!cabe(custoDeApagar(t))) {
      resultado.avisos.push(`sentinela ${velho.name} mantido: o orçamento da passagem acabou`);
      continue;
    }
    const { avisos } = await apagarSentinela(api, velho, { completo, arquivos, t });
    resultado.avisos.push(...avisos);
  }
  return resultado;
}

/** Os jobs de geração ativos da conta, ou `null` se o servidor não disse. */
async function geracoesAtivas(api, timeoutMs) {
  const r = await api('GET', '/api/agents/chat/active', { timeoutMs });
  const ids = ok2xx(r) ? corpoJson(r)?.activeJobIds : null;
  return Array.isArray(ids) ? ids : null;
}

/** Espera a conta sem NENHUMA geração ativa. `{ ok }` ou `{ ids }` (o último
 *  estado; `null` se o servidor não respondeu a lista). */
async function esperarSemGeracao(page, api, esperaMs) {
  let ids = null;
  const r = await sondarAte(
    page,
    esperaMs,
    async (restante) => {
      ids = await geracoesAtivas(api, Math.min(10000, restante));
      return ids != null && ids.length === 0 ? true : undefined;
    },
    1000,
  );
  return r.valor ? { ok: true } : { ids };
}

/**
 * A conta sem geração em andamento antes do próximo envio, CONFERIDO no
 * servidor. O grupo de concurrency do workflow (um por alvo, para todas as
 * runs) garante que nenhuma outra run usa a conta, então qualquer geração
 * ativa ou é desta passagem ou é anomalia. Espera; se não zerar, para SÓ os
 * jobs que esta passagem criou e identificou pela rota (`proprios`) e espera
 * de novo. O que ela não criou nunca é parado: falha. Servidor que não
 * responde a lista também é falha — sem prova, não se envia.
 */
async function garantirVez(page, api, proprios, t) {
  const antes = await esperarSemGeracao(page, api, t.ocioso);
  if (antes.ok) {
    return antes;
  }
  if (antes.ids == null) {
    return {
      falha:
        'não deu para confirmar que a conta de smoke está livre (GET /api/agents/chat/active falhou)',
    };
  }
  const meus = antes.ids.filter((id) => proprios.has(id));
  const alheios = antes.ids.filter((id) => !proprios.has(id));
  if (alheios.length > 0) {
    return {
      falha:
        `geração em andamento que esta passagem não identificou (${alheios.join(', ')}) — ` +
        'não paro o que não criei',
    };
  }
  if (meus.length > LIMITE_PARADAS) {
    return { falha: `${meus.length} gerações próprias em andamento — não saio parando` };
  }
  for (const id of meus) {
    await api('POST', '/api/agents/chat/abort', {
      json: { conversationId: id },
      timeoutMs: t.aborto,
    });
  }
  const depois = await esperarSemGeracao(page, api, t.ocioso);
  if (depois.ok) {
    return depois;
  }
  return {
    falha:
      depois.ids == null
        ? 'não deu para confirmar que a conta de smoke está livre (GET /api/agents/chat/active falhou)'
        : `geração ainda em andamento na conta de smoke (${depois.ids.join(', ')}) depois do pedido de parada`,
  };
}

/** Só as mensagens da conversa: o título dela na barra lateral contém a
 *  pergunta, e o histórico pode ter qualquer coisa (MessageRow). */
const SELETOR_MENSAGENS = '[data-testid="message-body"]';

function textoDasMensagens(page) {
  return page.evaluate(
    (seletor) => [...document.querySelectorAll(seletor)].map((e) => e.innerText).join('\n'),
    SELETOR_MENSAGENS,
  );
}

/**
 * UM turno pela UI: confere a vez da conta, abre `/c/new?<consulta>`
 * (`agent_id=` ou `spec=`), espera a SPA consumir a consulta, digita, envia, e
 * espera o turno fechar NO SERVIDOR — vigiando a tela pela assinatura de erro
 * de request, para falhar cedo. Não usa `prompt=&submit=true`: aquele caminho
 * some quando o tenant desliga `autoSubmitFromUrl`, e digitar é o que o
 * usuário faz.
 *
 * O job do turno só entra em `proprios` pelo id da rota /c/<uuid>: sem rota,
 * nada é adivinhado. Turno que não fechou (`aberto`) pode estar gerando: antes
 * de voltar, a vez é conferida de novo — parando o próprio, se identificado;
 * esperando, se não. Se a conta não ficou livre — antes ou depois —, volta
 * `{ encerrar: true }`, e quem chama não manda mais nada.
 */
async function conversar(
  page,
  api,
  { urlAlvo, consulta, pergunta, prazoMs, t = TEMPOS, proprios = new Set() },
) {
  const vez = await garantirVez(page, api, proprios, t);
  if (!vez.ok) {
    return { falha: vez.falha, encerrar: true };
  }
  let enviado = false;
  let conversaId = null;
  let turno;
  try {
    await page.goto(`${urlAlvo}/c/new?${consulta}`, {
      waitUntil: 'domcontentloaded',
      timeout: t.ui,
    });
    await page.waitForSelector('#prompt-textarea', { timeout: t.ui });
    // useQueryParams limpa a consulta da URL depois de aplicá-la (ou de
    // desistir dela — quem prova que aplicou é o `model` salvo, conferido por
    // quem chama).
    await page.waitForFunction(() => !/[?&](agent_id|spec)=/.test(window.location.search), null, {
      timeout: t.ui,
    });
    await page.waitForTimeout(t.pausa);
    await page.fill('#prompt-textarea', pergunta, { timeout: t.ui });
    await page.waitForSelector('[data-testid="send-button"]:not([disabled])', {
      timeout: t.ui,
    });
    enviado = true;
    await page.click('[data-testid="send-button"]', { timeout: t.ui });
    conversaId = await idDaConversa(page, t.rota);
    if (conversaId) {
      proprios.add(conversaId);
    }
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
    const depois = await garantirVez(page, api, proprios, t);
    if (!depois.ok) {
      return { conversaId, ...turno, falha: `${turno.falha}; ${depois.falha}`, encerrar: true };
    }
  }
  return { conversaId, ...turno };
}

/** Espera o turno salvo fechar, ou a tela mostrar a assinatura de erro de
 *  request. `aberto` marca o que pode ainda estar gerando. */
async function esperarTurno(page, api, conversaId, prazoMs) {
  let turno = { pendente: 'nenhuma leitura de /api/messages ainda' };
  const r = await sondarAte(
    page,
    prazoMs,
    async (restante) => {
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
        timeoutMs: Math.min(10000, restante),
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
      return turno.pendente ? undefined : turno;
    },
    2000,
  );
  return (
    r.valor ?? {
      falha: `o turno não fechou em ${prazoMs / 1000}s — ${turno.pendente}`,
      aberto: true,
    }
  );
}

/** Best-effort, como na passagem 4: a conversa de teste não precisa ficar no
 *  histórico da conta. */
async function apagarConversa(api, conversaId, t = TEMPOS) {
  if (!conversaId) {
    return null;
  }
  const r = await api('DELETE', '/api/convos', {
    json: { arg: { conversationId: conversaId } },
    timeoutMs: t.apagar,
  });
  return ok2xx(r) ? null : `limpeza da conversa ${conversaId} respondeu ${descreve(r)}`;
}

/** O fato aparece na TELA, nas mensagens: é a única asserção que passa pela
 *  renderização. */
async function fatoNaTela(page, fato, prazoMs) {
  const r = await sondarAte(page, prazoMs, async () =>
    contemFato(await textoDasMensagens(page), fato) ? true : undefined,
  );
  return r.valor === true;
}

/** Mensagem de falha de turno com rótulo. */
function rotular(alvo, turno) {
  const rotulo = turno.erro != null ? classificarFalha(turno.erro) : 'produto';
  return `sentinela ${alvo} [${rotulo}]: ${turno.falha}`;
}

/**
 * Uma pergunta com a política de retry de toda a passagem: até 2 tentativas,
 * cada uma em conversa nova, cada uma só se couber no orçamento. `julgar(turno)`
 * dá o veredito de um turno FECHADO (quem respondeu, o fato, a tela).
 *
 * O retry existe para o não-determinismo do modelo, então vale para todo turno
 * fechado que reprovou — resposta vazia inclusive. Não repete o que não fechou
 * (esperar de novo por um alvo quebrado) nem erro de provedor (repetir é o que
 * o operador faz). Devolve `{ ok }` ou `{ erro }`, e `encerrar` quando a conta
 * ficou com geração em andamento.
 */
async function perguntarComRetry(page, api, ctx, { alvo, consulta, pergunta, prazoMs, julgar }) {
  const avisos = [];
  let ultima = null;
  for (let tentativa = 1; tentativa <= 2; tentativa++) {
    if (!ctx.cabe(custoDaPergunta(prazoMs, ctx.t))) {
      const motivo = 'não perguntado — o orçamento da passagem não cobre mais um turno';
      ultima = ultima
        ? { ...ultima, falha: `${ultima.falha} (retry ${motivo})` }
        : { falha: motivo };
      break;
    }
    const turno = await conversar(page, api, { ...ctx, consulta, pergunta, prazoMs });
    const veredito = turno.ok ? await julgar(turno) : turno;
    const limpeza = await apagarConversa(api, turno.conversaId, ctx.t);
    if (limpeza) {
      avisos.push(limpeza);
    }
    if (veredito.ok) {
      if (tentativa > 1) {
        avisos.push(`sentinela ${alvo}: passou na 2ª tentativa (1ª: ${ultima.falha})`);
      }
      return { ok: true, avisos };
    }
    ultima = veredito;
    if (turno.encerrar) {
      return { erro: rotular(alvo, ultima), avisos, encerrar: true };
    }
    if (turno.aberto) {
      break;
    }
    if (turno.erro != null && classificarFalha(turno.erro) === 'provedor') {
      break;
    }
  }
  return { erro: rotular(alvo, ultima), avisos };
}

/** O veredito de um turno fechado de capacidade: quem respondeu, o fato e,
 *  no file_search, a tela. */
async function julgarCapacidade(page, cap, agenteId, turno, t) {
  const quem = conferirModelo(turno.resposta, agenteId);
  if (quem) {
    return { falha: quem };
  }
  const { fato } = CAPACIDADES[cap];
  if (cap !== 'file_search') {
    return vereditoContexto(turno.texto, fato);
  }
  const v = vereditoFileSearch(turno.resposta, turno.texto, fato);
  if (v.ok && !(await fatoNaTela(page, fato, t.tela))) {
    return { falha: 'o servidor tem o fato, mas as mensagens na tela não o mostram' };
  }
  return v;
}

/**
 * A passagem inteira, sobre uma página JÁ logada. Devolve `{ erros, avisos,
 * conferidos }`; quem chama decide o código de saída. `prazos` só existe para
 * a prova encurtar os relógios (`orcamento`, `turno`, e qualquer chave de
 * `TEMPOS`).
 */
async function executarSentinelas({ page, api, urlAlvo, manifesto, log = () => {}, prazos = {} }) {
  const erros = [];
  const avisos = [];
  const conferidos = [];
  const { orcamento = ORCAMENTO_MS, turno: prazoTurnoMs, ...tempos } = prazos;
  const t = { ...TEMPOS, ...tempos };
  const fim = Date.now() + orcamento;
  const cabe = (custoMs) => Date.now() + custoMs <= fim;
  const ctx = { urlAlvo, t, cabe, proprios: new Set() };
  // Depois de um `encerrar`, nada mais é enviado: as perguntas que faltam
  // viram um erro só, que diz por quê.
  let encerrada = null;
  const encerrar = (v) => {
    if (v.encerrar) {
      encerrada = 'a passagem foi encerrada com geração em andamento na conta de smoke';
    }
  };

  const [eu, config, endpoints] = await Promise.all([
    api('GET', '/api/user', { timeoutMs: t.api }),
    api('GET', '/api/config', { timeoutMs: t.api }),
    api('GET', '/api/endpoints', { timeoutMs: t.api }),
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

  // Cada pergunta, capacidade ou spec, passa por aqui: mesma política de
  // retry, mesmo encerramento.
  const perguntar = async (alvo, pedido) => {
    if (encerrada) {
      erros.push(`sentinela ${alvo}: não perguntado — ${encerrada}`);
      return;
    }
    const v = await perguntarComRetry(page, api, ctx, { alvo, ...pedido });
    avisos.push(...v.avisos);
    if (v.ok) {
      conferidos.push(alvo);
      log(`sentinela ${alvo}: ok`);
    } else {
      erros.push(v.erro);
    }
    encerrar(v);
  };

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
      cabe,
      t,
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
      log(`sentinela ${cap}: ${sentinela.criado ? 'criado' : 'existente'} ${sentinela.nome}`);
      await perguntar(cap, {
        consulta: new URLSearchParams({ agent_id: sentinela.id }).toString(),
        pergunta: CAPACIDADES[cap].pergunta,
        prazoMs: prazoTurnoMs ?? CAPACIDADES[cap].prazoMs,
        julgar: (turno) => julgarCapacidade(page, cap, sentinela.id, turno, t),
      });
    }
  }

  for (const nome of perguntaveis) {
    await perguntar(`modelo ${nome}`, {
      consulta: new URLSearchParams({ spec: nome }).toString(),
      pergunta: PERGUNTA_MODELO,
      prazoMs: prazoTurnoMs ?? PRAZO_MODELO_MS,
      julgar: (turno) => {
        const quem = conferirModelo(turno.resposta, specs.get(nome).preset.model);
        return quem ? { falha: quem } : { ok: true };
      },
    });
  }
  return { erros, avisos, conferidos };
}

module.exports = {
  PREFIXO,
  DESCRICAO,
  MARCA_PROVISORIA,
  descricaoProvisoria,
  INSTRUCOES,
  CAPACIDADES,
  MAX_SPECS,
  ORCAMENTO_MS,
  TEMPOS,
  PERGUNTA_MODELO,
  PRAZO_MODELO_MS,
  custoDaPergunta,
  custoDaProvisao,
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
