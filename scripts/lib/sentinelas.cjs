/*
 * Sentinelas (scripts/sentinelas.cjs, labschat-sentinelas.yml): agentes de teste que provam, depois de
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
 *     conta só gera o que esta execução mandou; ainda assim, antes de cada
 *     envio a conta tem de estar sem geração NO SERVIDOR
 *     (`GET /api/agents/chat/active`), porque um turno que estoura o prazo
 *     segue gerando. Só se para o que a execução criou e identificou pela
 *     rota; o resto é espera, e depois falha — a execução termina vermelha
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
  ok2xx,
  corpoJson,
  descreve,
  limite,
  garantirVez,
  turnoComVez,
  apagarConversa,
  sondarAte,
  textoDasMensagens,
  lerCorpoDoUpload,
  LIMITE_PARADAS,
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
// O modelo responde "OK": um minuto é folga de sobra, e o teto da execução
// conta com ele.
const PRAZO_MODELO_MS = 60000;
// Um por provedor, o mais barato de cada. O teto é o que torna o orçamento
// abaixo honesto: cada spec custa um turno, e dois com o retry.
const MAX_SPECS = 3;

/**
 * O teto do job de sentinelas (labschat-sentinelas.yml), e quanto dele é do
 * script. O script corre contra um PRAZO ABSOLUTO — início + TETO_DO_SCRIPT_MS
 * —, e tudo consome dele: o navegador, o login frio, as leituras iniciais.
 * Cada etapa (provisão de uma capacidade, tentativa de pergunta, limpeza) só
 * COMEÇA se o pior caso dela cabe no que resta; a que não cabe não roda e vira
 * "não verificado por tempo" (saída 3, amarelo), não vermelho de produto: o
 * gate decide o que fazer com isso.
 *
 * 30 min: o caminho obrigatório no pior caso (`custoDoCaminhoObrigatorio`:
 * navegador, login frio, leituras, provisão e as DUAS tentativas do
 * file_search, ~27 min) tem de caber no teto, e a prova falha se deixar de
 * caber.
 */
const JOB_MS = 30 * 60000;
// Checkout, node, playwright e chromium em cache, antes do script — e o
// "Set up job" do runner, que roda antes do primeiro passo que grava o início.
const INSTALACAO_MS = 90000;
// Parar a própria geração quando o prazo acaba no meio de uma pergunta: um
// tempo PRÓPRIO, fora do prazo dos sentinelas (que já acabou), para a próxima
// run do grupo não achar um job alheio na conta.
const PARADA_FINAL_MS = 15000;
// A saída do script: o screenshot (prazo de ação, 30 s), fechar o navegador e
// os dois passos de upload (veredito e screenshots) do workflow.
const SAIDA_MS = 90000;
// O que fica reservado depois do fim dos sentinelas: a parada final e a saída
// — é o que garante que o artifact do veredito sobe antes do timeout-minutes.
const FOLGA_MS = PARADA_FINAL_MS + SAIDA_MS;
const TETO_DO_SCRIPT_MS = JOB_MS - INSTALACAO_MS - FOLGA_MS;
// Orçamento padrão de quem chama o executor sem prazo absoluto (a prova).
const ORCAMENTO_PADRAO_MS = 10 * 60000;
// `chromium.launch` (com timeout explícito) e o contexto/página.
const NAVEGADOR_MS = 35000;
const LANCAR_MS = 30000;
// Ler as fixtures do disco: local, pequeno.
const FIXTURES_MS = 1000;

/**
 * Cada espera da execução, explícita. O pior caso de cada etapa é a soma
 * destes números, e só vale porque nenhuma espera passa do seu: as sondagens
 * vão por `sondarAte`, e toda ação e chamada à API leva timeout.
 */
const TEMPOS = {
  // carga COMPLETA da SPA em /c/new?…: o goto e o composer montar. O mesmo
  // prazo da primeira navegação (SMOKE_TIMEOUT_MS): o container pode estar
  // frio depois do deploy
  carga: 45000,
  // cada espera da UI com a SPA montada (consulta consumida, fill, botão,
  // clique)
  ui: 10000,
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
// Páginas da listagem de sentinelas e de conversas (100 por página).
const MAX_PAGINAS = 3;
// Evidências antigas apagadas por execução: o resto fica para a seguinte.
const MAX_EVIDENCIAS_APAGADAS = 5;

/** Uma conferência de vez: espera, para os próprios, espera de novo. */
const custoDaVez = (t) => 2 * t.ocioso + LIMITE_PARADAS * t.aborto;

/**
 * O pior caso de UMA tentativa de pergunta, a partir de `TEMPOS` e do prazo do
 * turno: a vez da conta antes; a carga da SPA (goto e composer); as quatro
 * esperas da UI até o envio; a pausa; a rota; a leitura de /chat/active que
 * adota o job de um envio sem rota; o turno; a vez depois de um turno que não
 * fechou; a tela e a limpeza.
 */
function custoDaPergunta(prazoMs, t = TEMPOS) {
  return (
    2 * custoDaVez(t) +
    2 * t.carga +
    4 * t.ui +
    t.pausa +
    t.rota +
    Math.min(10000, t.ocioso) +
    prazoMs +
    t.tela +
    t.apagar
  );
}

/**
 * O pior caso do login frio, a partir das esperas que `entrar` usa: a página
 * de login, o formulário e a shell logada (`timeoutMs`, o container pode estar
 * frio depois do deploy), os dois fill e o clique, o modal de termos (duas
 * ações e 5 s) e o Bearer aparecer no tráfego (`acaoMs`).
 */
function custoDoLogin(timeoutMs, acaoMs) {
  return 3 * timeoutMs + 3 * acaoMs + (2 * acaoMs + 5000) + acaoMs;
}

/**
 * Quantas tentativas cada capacidade reserva antes de começar. O file_search
 * reserva as DUAS: é a capacidade que a 0.7 quebrou, e a primeira busca depois
 * de mudar o esquema de vetores reindexa (~150 s) — sem a reserva, o retry
 * quase nunca caberia.
 */
const RESERVA = { file_search: 2, contexto: 1 };

/** Limpar evidências antigas: listar conversas e apagar as que passaram. */
const custoDeLimparEvidencias = (t = TEMPOS) =>
  MAX_PAGINAS * t.api + MAX_EVIDENCIAS_APAGADAS * t.apagar;

/** Apagar um sentinela: expandir, DELETE do agente, listar e apagar arquivos. */
const custoDeApagar = (t = TEMPOS) => 4 * t.api;

/**
 * O pior caso de provisionar UMA capacidade: a listagem dos sentinelas, até 3
 * candidatos apagados (os marcados) ou expandidos, a criação (POST, upload,
 * conferência, PATCH da marca) e o rollback de uma criação que falhou.
 */
const custoDaProvisao = (t = TEMPOS) =>
  MAX_PAGINAS * t.api + 3 * custoDeApagar(t) + 6 * t.api + t.upload + custoDeApagar(t);

/**
 * O pior caso do que TEM de caber para os sentinelas valerem alguma coisa: o
 * navegador, o login frio, as leituras iniciais (user, config, endpoints, em
 * paralelo), as fixtures, a provisão do file_search e as DUAS tentativas dele.
 * O script recusa rodar (saída 2) se isto passar do teto — um SMOKE_TIMEOUT_MS
 * grande demais quebraria a reserva em silêncio.
 */
function custoDoCaminhoObrigatorio(timeoutMs, acaoMs, t = { ...TEMPOS, carga: timeoutMs }) {
  return (
    NAVEGADOR_MS +
    custoDoLogin(timeoutMs, acaoMs) +
    t.api +
    FIXTURES_MS +
    custoDaProvisao(t) +
    RESERVA.file_search * custoDaPergunta(CAPACIDADES.file_search.prazoMs, t)
  );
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
 * Ausente ou vazio → `{ pulada }`, e quem chama decide: o script de
 * sentinelas trata como configuração errada (saída 2).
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
 * Rótulo da falha de um turno. "provedor" é o que o deploy não causou e o
 * operador roda de novo; "produto" é o resto, e é o que o gate existe para
 * pegar. Não há bypass: o rótulo só diz onde olhar.
 *
 * "provedor" SÓ quando o erro estruturado que o app salvou identifica a chamada
 * ao provedor de LLM: os `type` que packages/api/src/agents (failures/terminal,
 * errors) só produz quando o rastreador de erro do MODELO viu a falha —
 * `upstream_model_error` (com o status do provedor, 429 incluído),
 * `model_rate_limit`, `model_stream_closed/stalled`. Texto solto não conta:
 * "internal server error", "status 500", ECONNRESET e o 500 do rag_api numa
 * busca de arquivo são exatamente a regressão que os sentinelas existem para
 * pegar, e `{"status":429}` sem tipo pode ser o limitador do próprio app.
 */
const TIPOS_DE_PROVEDOR = [
  'upstream_model_error',
  'model_rate_limit',
  'model_stream_closed',
  'model_stream_stalled',
];

/** Os objetos JSON do detalhe de um erro salvo: o app grava um texto de
 *  fallback e o JSON na linha seguinte, ou só o JSON. */
function errosEstruturados(texto) {
  const candidatos = [texto, ...texto.split('\n')];
  const chave = texto.indexOf('{');
  if (chave > 0) {
    candidatos.push(texto.slice(chave));
  }
  const objetos = [];
  for (const c of candidatos) {
    try {
      const o = JSON.parse(c.trim());
      if (o != null && typeof o === 'object') {
        objetos.push(o);
      }
    } catch {
      // não é JSON: não é evidência estruturada
    }
  }
  return objetos;
}

function classificarFalha(detalhe) {
  return errosEstruturados(String(detalhe ?? '')).some((e) => TIPOS_DE_PROVEDOR.includes(e.type))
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
        // `agents`, como o painel de agente do cliente quando o agente não tem
        // provedor no formulário: o roteamento (packages/api/src/files/upload/
        // routing.ts) resolve o provedor pelo `agent_id`, e o upload passa
        // pelo mesmo caminho e pelos mesmos filtros que o do usuário.
        antes: { endpoint: 'agents' },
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
 * Devolve `{ agentes: {cap: agente}, falhas: [{cap, msg}], avisos, semTempo: [cap] }`.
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
  const resultado = { agentes: {}, falhas: [], avisos: [], semTempo: [] };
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
      resultado.semTempo.push(cap);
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
        // Pelo mesmo motivo o PATCH manda a UNIÃO, não só as da capacidade.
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
              tools: [...new Set([...ferramentas, ...def.tools])],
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
      resultado.avisos.push(`sentinela ${velho.name} mantido: o orçamento da execução acabou`);
      continue;
    }
    const { avisos } = await apagarSentinela(api, velho, { completo, arquivos, t });
    resultado.avisos.push(...avisos);
  }
  return resultado;
}

/**
 * UM turno pela UI, com o contrato compartilhado (`turnoComVez` em
 * scripts/lib/smoke.cjs: vez da conta, envio, rota ou adoção do único job
 * novo, turno no servidor, parada do próprio). O envio daqui abre
 * `/c/new?<consulta>` (`agent_id=` ou `spec=`), espera a SPA consumir a
 * consulta, digita e clica. Não usa `prompt=&submit=true`: aquele caminho some
 * quando o tenant desliga `autoSubmitFromUrl`, e digitar é o que o usuário faz.
 */
async function conversar(
  page,
  api,
  {
    urlAlvo,
    consulta,
    pergunta,
    prazoMs,
    preparar,
    t = TEMPOS,
    proprios = new Set(),
    fim = Infinity,
  },
) {
  return turnoComVez(page, api, {
    t,
    proprios,
    prazoMs,
    fim,
    enviar: async () => {
      // Carga completa da SPA: o prazo é o da primeira navegação, não o da UI.
      await page.goto(`${urlAlvo}/c/new?${consulta}`, {
        waitUntil: 'domcontentloaded',
        timeout: limite(fim, t.carga),
      });
      await page.waitForSelector('#prompt-textarea', { timeout: limite(fim, t.carga) });
      // useQueryParams limpa a consulta da URL depois de aplicá-la (ou de
      // desistir dela — quem prova que aplicou é o `model` salvo, conferido
      // por quem chama).
      await page.waitForFunction(() => !/[?&](agent_id|spec)=/.test(window.location.search), null, {
        timeout: limite(fim, t.ui),
      });
      await page.waitForTimeout(limite(fim, t.pausa));
      if (preparar) await preparar();
      await page.fill('#prompt-textarea', pergunta, { timeout: limite(fim, t.ui) });
      await page.waitForSelector('[data-testid="send-button"]:not([disabled])', {
        timeout: limite(fim, t.ui),
      });
      await page.click('[data-testid="send-button"]', { timeout: limite(fim, t.ui) });
    },
  });
}

/** O fato aparece na TELA, nas mensagens: é a única asserção que passa pela
 *  renderização. */
async function fatoNaTela(page, fato, prazoMs, fim = Infinity) {
  const r = await sondarAte(
    page,
    prazoMs,
    async () => (contemFato(await textoDasMensagens(page), fato) ? true : undefined),
    500,
    fim,
  );
  return r.valor === true;
}

/** O prefixo do título de uma conversa guardada como evidência de vermelho. */
const PREFIXO_EVIDENCIA = 'zz-sentinela-evidencia';

/**
 * Guarda a conversa de um vermelho como evidência: renomeia com o prefixo (a
 * limpeza do fim de cada execução a reconhece) e devolve o que vai no
 * veredito. A renomeação é best-effort — a conversa fica de qualquer jeito.
 */
async function guardarEvidencia(api, ctx, alvo, conversaId) {
  const titulo = `${PREFIXO_EVIDENCIA} ${alvo} ${new Date().toISOString()}`;
  const r = await api('POST', '/api/convos/update', {
    json: { arg: { conversationId: conversaId, title: titulo } },
    timeoutMs: limite(ctx.fim, ctx.t.apagar),
  });
  return {
    evidencia: { alvo, conversaId, url: `${ctx.urlAlvo}/c/${conversaId}` },
    aviso: ok2xx(r) ? null : `evidência ${conversaId} sem o título de evidência (${descreve(r)})`,
  };
}

/**
 * Limpa as evidências de vermelho de execuções ANTERIORES (`daRun` são as
 * desta, que nunca saem), mantendo a mais recente delas — roda no fim de cada
 * execução, então a de um vermelho fica até depois do próximo: elas
 * existem para quem investiga o último, não para acumular na conta de smoke.
 * Lista as conversas (a busca do servidor depende do Meilisearch, que o
 * tenant pode não ter) e filtra pelo prefixo do título. Devolve avisos.
 */
async function limparEvidencias(api, t, fim = Infinity, daRun = new Set()) {
  const avisos = [];
  const achadas = [];
  let cursor = null;
  for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
    const q = new URLSearchParams({ limit: '100' });
    if (cursor) {
      q.set('cursor', cursor);
    }
    const r = await api('GET', `/api/convos?${q}`, { timeoutMs: limite(fim, t.api) });
    const corpo = ok2xx(r) ? corpoJson(r) : null;
    if (!Array.isArray(corpo?.conversations)) {
      avisos.push(`evidências antigas não listadas: GET /api/convos respondeu ${descreve(r)}`);
      return avisos;
    }
    // As desta execução não entram: são o vermelho que acabou de acontecer.
    achadas.push(
      ...corpo.conversations.filter(
        (c) => String(c?.title ?? '').startsWith(PREFIXO_EVIDENCIA) && !daRun.has(c.conversationId),
      ),
    );
    if (!corpo.nextCursor) {
      break;
    }
    cursor = corpo.nextCursor;
  }
  const velhas = achadas
    .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
    .slice(1, 1 + MAX_EVIDENCIAS_APAGADAS);
  for (const c of velhas) {
    const aviso = await apagarConversa(api, c.conversationId, limite(fim, t.apagar));
    if (aviso) {
      avisos.push(aviso);
    }
  }
  return avisos;
}

/** Mensagem de falha de turno com rótulo. */
function rotular(alvo, turno) {
  const rotulo = turno.erro != null ? classificarFalha(turno.erro) : 'produto';
  return `sentinela ${alvo} [${rotulo}]: ${turno.falha}`;
}

/**
 * Uma pergunta com a política de retry de toda a execução: até 2 tentativas,
 * cada uma em conversa nova, cada uma só se couber no orçamento. `julgar(turno)`
 * dá o veredito de um turno FECHADO (quem respondeu, o fato, a tela); se ele
 * mesmo quebrar, é falha daquele turno, não da execução.
 *
 * O retry existe para o não-determinismo do modelo, então vale para todo turno
 * fechado que reprovou — resposta vazia inclusive. Não repete o que não fechou
 * (esperar de novo por um alvo quebrado) nem erro de provedor (repetir é o que
 * o operador faz). Devolve `{ ok }`, `{ erro, evidencia? }` ou
 * `{ naoVerificado }` (nem a 1ª tentativa coube, ou o prazo do job acabou no
 * meio), e `encerrar` quando a conta ficou com geração em andamento.
 *
 * Conversas: as de verde e as de "não verificado" são apagadas; a da ÚLTIMA
 * tentativa de um vermelho fica, como evidência (`guardarEvidencia`).
 */
async function perguntarComRetry(
  page,
  api,
  ctx,
  { alvo, consulta, pergunta, prazoMs, julgar, reserva = 1 },
) {
  const avisos = [];
  const conversas = [];
  let ultima = null;
  const apagar = async (ids) => {
    for (const id of ids) {
      const prazo = prazoEsgotado(ctx.fim) ? ctx.t.apagar : limite(ctx.fim, ctx.t.apagar);
      const aviso = await apagarConversa(api, id, prazo);
      if (aviso) {
        avisos.push(aviso);
      }
    }
  };
  const vermelho = async (extra = {}) => {
    const guardada = conversas.at(-1);
    await apagar(conversas.slice(0, -1));
    if (!guardada) {
      return { erro: rotular(alvo, ultima), avisos, ...extra };
    }
    const { evidencia, aviso } = await guardarEvidencia(api, ctx, alvo, guardada);
    if (aviso) {
      avisos.push(aviso);
    }
    return {
      erro: `${rotular(alvo, ultima)} — evidência: ${evidencia.url}`,
      evidencia,
      avisos,
      ...extra,
    };
  };
  for (let tentativa = 1; tentativa <= 2; tentativa++) {
    // A 1ª tentativa exige o que a capacidade reserva (o file_search, as duas).
    const exigidas = tentativa === 1 ? reserva : 1;
    if (!ctx.cabe(exigidas * custoDaPergunta(prazoMs, ctx.t))) {
      if (!ultima) {
        return {
          naoVerificado: `${alvo}: não verificado por tempo — o turno não cabe no que resta`,
          avisos,
        };
      }
      // A 1ª reprovou de fato: é vermelho, só sem a 2ª chance.
      ultima = { ...ultima, falha: `${ultima.falha} (sem tempo para o retry)` };
      break;
    }
    const turno = await conversar(page, api, { ...ctx, consulta, pergunta, prazoMs });
    if (turno.conversaId) {
      conversas.push(turno.conversaId);
    }
    let veredito = turno;
    if (turno.ok) {
      try {
        veredito = await julgar(turno);
      } catch (e) {
        veredito = { falha: `não deu para julgar o turno — ${e.message.split('\n')[0]}` };
      }
    }
    if (veredito.ok) {
      await apagar(conversas);
      if (tentativa > 1) {
        avisos.push(`sentinela ${alvo}: passou na 2ª tentativa (1ª: ${ultima.falha})`);
      }
      return { ok: true, avisos };
    }
    // O prazo do JOB acabou no meio da pergunta: as esperas foram cortadas
    // por ele, e o que falhou não diz nada do alvo.
    if (prazoEsgotado(ctx.fim)) {
      // Antes de sair, a PRÓPRIA geração para — com um prazo próprio e curto
      // (PARADA_FINAL_MS, reservado fora do prazo dos sentinelas): as esperas
      // de `turnoComVez` foram cortadas no fim, e a próxima run do grupo
      // acharia o job ainda gerando.
      const parada = await garantirVez(
        page,
        api,
        ctx.proprios,
        ctx.t,
        Date.now() + PARADA_FINAL_MS,
      );
      if (!parada.ok) {
        avisos.push(`${alvo}: a geração própria não parou na saída — ${parada.falha}`);
      }
      await apagar(conversas);
      return {
        naoVerificado: `${alvo}: não verificado por tempo — o prazo do job acabou durante a pergunta`,
        avisos,
      };
    }
    ultima = veredito;
    if (turno.encerrar) {
      return vermelho({ encerrar: true });
    }
    if (turno.aberto) {
      break;
    }
    if (turno.erro != null && classificarFalha(turno.erro) === 'provedor') {
      break;
    }
  }
  return vermelho();
}

/** O veredito de um turno fechado de capacidade: quem respondeu, o fato e,
 *  no file_search, a tela. */
async function julgarCapacidade(page, cap, agenteId, turno, t, fim = Infinity) {
  const quem = conferirModelo(turno.resposta, agenteId);
  if (quem) {
    return { falha: quem };
  }
  const { fato } = CAPACIDADES[cap];
  if (cap !== 'file_search') {
    return vereditoContexto(turno.texto, fato);
  }
  const v = vereditoFileSearch(turno.resposta, turno.texto, fato);
  if (v.ok && !(await fatoNaTela(page, fato, t.tela, fim))) {
    return { falha: 'o servidor tem o fato, mas as mensagens na tela não o mostram' };
  }
  return v;
}

/**
 * Os sentinelas inteiros, sobre uma página JÁ logada, contra o prazo absoluto
 * `fim`. Devolve `{ erros, configuracao, avisos, naoVerificados, conferidos,
 * evidencias }`;
 * quem chama decide o código de saída (`codigoDeSaida`). `prazos` só
 * existe para a prova encurtar os relógios (`orcamento`, `turno`, e qualquer
 * chave de `TEMPOS`).
 */
async function executarSentinelas({
  page,
  api,
  urlAlvo,
  manifesto,
  log = () => {},
  prazos = {},
  fim: fimDado,
}) {
  const erros = [];
  // Manifesto que não casa com o alvo: saída 2, nunca vermelho de produto.
  const configuracao = [];
  const avisos = [];
  const naoVerificados = [];
  const conferidos = [];
  const { orcamento = ORCAMENTO_PADRAO_MS, turno: prazoTurnoMs, ...tempos } = prazos;
  const t = { ...TEMPOS, ...tempos };
  const fim = fimDado ?? Date.now() + orcamento;
  const cabe = (custoMs) => Date.now() + custoMs <= fim;
  const ctx = { urlAlvo, t, cabe, fim, proprios: new Set() };
  // Conversas de vermelho guardadas, para o veredito (docs/smoke.md).
  const evidencias = [];
  // Depois de um `encerrar`, nada mais é enviado: as perguntas que faltam
  // viram um erro só, que diz por quê.
  let encerrada = null;
  const encerrar = (v) => {
    if (v.encerrar) {
      encerrada = 'a execução foi encerrada com geração em andamento na conta de smoke';
    }
  };

  const [eu, config, endpoints] = await Promise.all([
    api('GET', '/api/user', { timeoutMs: limite(fim, t.api) }),
    api('GET', '/api/config', { timeoutMs: limite(fim, t.api) }),
    api('GET', '/api/endpoints', { timeoutMs: limite(fim, t.api) }),
  ]);
  const userId = ok2xx(eu) ? (corpoJson(eu)?.id ?? corpoJson(eu)?._id) : null;
  const modelSpecs = ok2xx(config) ? corpoJson(config)?.modelSpecs : null;
  const catalogo = modelSpecs?.list;
  const mapaEndpoints = (ok2xx(endpoints) && corpoJson(endpoints)) || {};
  if (!userId) {
    erros.push(`sentinelas: GET /api/user respondeu ${descreve(eu)} — sem identidade da conta`);
    return { erros, configuracao, avisos, naoVerificados, conferidos, evidencias };
  }
  if (!ok2xx(config)) {
    erros.push(`sentinelas: GET /api/config respondeu ${descreve(config)}`);
    return { erros, configuracao, avisos, naoVerificados, conferidos, evidencias };
  }
  if (!Array.isArray(catalogo)) {
    configuracao.push('o alvo não tem modelSpecs no /api/config — o manifesto fala de specs');
    return { erros, configuracao, avisos, naoVerificados, conferidos, evidencias };
  }
  const specs = new Map(catalogo.map((sp) => [sp?.name, sp]));
  // Só spec com modelo de provedor no preset prova alguma coisa: sem
  // `preset.model` não há como conferir quem respondeu, e uma spec de agente
  // responde pelo agente, não pelo provedor. É erro do manifesto, não pergunta.
  const perguntaveis = [];
  for (const nome of manifesto.specs) {
    const preset = specs.get(nome)?.preset;
    if (!specs.has(nome)) {
      configuracao.push(`a spec '${nome}' do manifesto não está no catálogo do alvo`);
    } else if (!preset?.endpoint || !preset.model || preset.endpoint === 'agents') {
      configuracao.push(
        `a spec '${nome}' do manifesto não tem endpoint/model de provedor no ` +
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
    } else if (v.naoVerificado) {
      naoVerificados.push(v.naoVerificado);
    } else {
      erros.push(v.erro);
      if (v.evidencia) {
        evidencias.push(v.evidencia);
      }
    }
    encerrar(v);
  };

  if (manifesto.capacidades.length > 0 && modelSpecs.enforce === true) {
    // buildEndpointOption recusa ("No model spec selected") todo turno sem
    // spec, e um agente da conta não é spec: perguntar só fabricaria um
    // vermelho de "produto". É configuração do manifesto, e é dita como tal.
    configuracao.push(
      'o alvo tem modelSpecs.enforce=true, que recusa agentes fora do catálogo — ' +
        'declare "capacidades": [] no manifesto deste tenant',
    );
  } else if (manifesto.capacidades.length > 0 && !perguntaveis.includes(manifesto.agente)) {
    configuracao.push(
      `a spec '${manifesto.agente}' não serve para mover os agentes ` +
        '(fora do catálogo, ou sem endpoint/model de provedor no preset)',
    );
  } else if (manifesto.capacidades.length > 0) {
    const preset = specs.get(manifesto.agente).preset;
    const agente = {
      provider: preset.endpoint,
      model: preset.model,
      endpointType: mapaEndpoints[preset.endpoint]?.type ?? '',
    };
    // file_search primeiro: é a que a 0.7 quebrou, e a que reserva o retry.
    const caps = Object.keys(CAPACIDADES).filter((c) => manifesto.capacidades.includes(c));
    for (const cap of caps) {
      const prazoMs = prazoTurnoMs ?? CAPACIDADES[cap].prazoMs;
      const reserva = RESERVA[cap] ?? 1;
      const perguntas = reserva * custoDaPergunta(prazoMs, t);
      // A provisão só começa se, depois dela, as tentativas reservadas cabem.
      if (!cabe(custoDaProvisao(t) + perguntas)) {
        naoVerificados.push(
          `${cap}: não verificado por tempo — provisão e pergunta não cabem no que resta`,
        );
        continue;
      }
      // Falha transitória ao listar agentes, ou fixture com defeito, derruba
      // só esta capacidade: as perguntas por spec não dependem de agente.
      let prov;
      try {
        prov = await provisionar({
          api,
          userId,
          capacidades: [cap],
          fixtures: carregarFixtures([cap]),
          agente,
          cabe: (custoMs) => cabe(custoMs + perguntas),
          t,
        });
      } catch (e) {
        erros.push(`sentinela ${cap} [produto]: provisão falhou — ${e.message}`);
        continue;
      }
      avisos.push(...prov.avisos);
      for (const { msg } of prov.falhas) {
        erros.push(`sentinela ${cap} [produto]: provisão falhou — ${msg}`);
      }
      if (prov.semTempo.length > 0) {
        naoVerificados.push(`${cap}: não verificado por tempo — a provisão não coube`);
      }
      const sentinela = prov.agentes[cap];
      if (!sentinela) {
        continue;
      }
      log(`sentinela ${cap}: ${sentinela.criado ? 'criado' : 'existente'} ${sentinela.nome}`);
      await perguntar(cap, {
        consulta: new URLSearchParams({ agent_id: sentinela.id }).toString(),
        pergunta: CAPACIDADES[cap].pergunta,
        prazoMs,
        reserva,
        julgar: (turno) => julgarCapacidade(page, cap, sentinela.id, turno, t, fim),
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
  // No FIM, fora do caminho obrigatório: as evidências DESTA execução ficam
  // todas; das anteriores, fica a mais recente e as outras saem.
  if (cabe(custoDeLimparEvidencias(t))) {
    avisos.push(
      ...(await limparEvidencias(api, t, fim, new Set(evidencias.map((e) => e.conversaId)))),
    );
  }
  return { erros, configuracao, avisos, naoVerificados, conferidos, evidencias };
}

/**
 * O instante absoluto em que os sentinelas têm de acabar. Com o início do JOB
 * (`SENTINELAS_INICIO_JOB`, epoch em segundos, gravado no primeiro passo do
 * workflow): início + JOB_MS − INSTALACAO_MS (o que roda antes do primeiro
 * passo, que o início gravado não vê) − FOLGA_MS (a parada final e a saída,
 * para o artifact do veredito sempre subir). Um setup lento encurta o que
 * sobra para os sentinelas, e nunca empurra o job para além do
 * timeout-minutes. Sem ele (uso local): agora + TETO_DO_SCRIPT_MS.
 */
function fimDoScript({ inicioJobSeg, agora = Date.now() }) {
  const inicio = Number(inicioJobSeg);
  if (Number.isFinite(inicio) && inicio > 0) {
    return inicio * 1000 + JOB_MS - INSTALACAO_MS - FOLGA_MS;
  }
  return agora + TETO_DO_SCRIPT_MS;
}

/**
 * Uma falha aconteceu porque o prazo do job acabou? As esperas são cortadas no
 * `fim` (`limite`), então um timeout que estoura junto com ele é falta de
 * tempo, não defeito do alvo: vira "não verificado", não vermelho.
 */
function prazoEsgotado(fim, agora = Date.now()) {
  return agora >= fim - 1000;
}

const VEREDITOS = { 0: 'verde', 1: 'vermelho', 2: 'configuracao', 3: 'nao_verificado' };

/**
 * O veredito que o gate lê (o artifact `sentinelas-veredito.json`, ver
 * docs/smoke.md): o código, o nome dele e os itens de cada classe, com as
 * evidências de vermelho. As anotações do Actions são só para humanos — o
 * runner acrescenta as dele ("Process completed with exit code 3."), e um
 * contrato não pode depender de "só tais anotações".
 */
function montarVeredito(resultado, { url, digest }) {
  const codigo = codigoDeSaida(resultado);
  return {
    codigo,
    veredito: VEREDITOS[codigo],
    url,
    digest: digestDaImagem(digest),
    itens: {
      vermelhos: resultado.erros,
      configuracao: resultado.configuracao ?? [],
      naoVerificados: resultado.naoVerificados ?? [],
      conferidos: resultado.conferidos ?? [],
      avisos: resultado.avisos ?? [],
    },
    evidencias: resultado.evidencias ?? [],
  };
}

/**
 * O digest da imagem que o alvo serve, como quem disparou declarou (o deploy
 * do labschat-ansible passa o pin que acabou de aplicar). É o que amarra o
 * veredito a uma imagem: o `make promote` só aceita verde cujo digest é o do
 * pin promovido. Fora da forma `sha256:<64 hex>` vira null — um veredito sem
 * digest nunca autoriza promoção.
 */
function digestDaImagem(digest) {
  return typeof digest === 'string' && /^sha256:[0-9a-f]{64}$/.test(digest) ? digest : null;
}

/** O veredito em Markdown, para o step summary da run. */
function resumoDoVeredito(v) {
  const lista = (titulo, itens) =>
    itens.length > 0 ? `\n**${titulo}**\n\n${itens.map((x) => `- ${x}`).join('\n')}\n` : '';
  return (
    `## Sentinelas: ${v.veredito} (saída ${v.codigo})\n\nAlvo: ${v.url}\n` +
    `\nImagem: ${v.digest ?? 'não declarada'}\n` +
    lista('Vermelhos', v.itens.vermelhos) +
    lista('Configuração', v.itens.configuracao) +
    lista('Não verificados por tempo', v.itens.naoVerificados) +
    lista('Conferidos', v.itens.conferidos) +
    lista(
      'Evidências (conversas guardadas)',
      v.evidencias.map((e) => `${e.alvo}: ${e.url}`),
    )
  );
}

/** O texto de uma anotação do Actions, escapado como a spec dos workflow
 *  commands pede: `%` → `%25`, `\r` → `%0D`, `\n` → `%0A`. */
function escaparAnotacao(msg) {
  return String(msg).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

/** O código de saída do script de sentinelas (docs/smoke.md): vermelho de
 *  produto vence configuração, que vence "não verificado por tempo", que vence
 *  verde. */
function codigoDeSaida({ erros, configuracao = [], naoVerificados }) {
  if (erros.length > 0) {
    return 1;
  }
  if (configuracao.length > 0) {
    return 2;
  }
  return naoVerificados.length > 0 ? 3 : 0;
}

module.exports = {
  digestDaImagem,
  codigoDeSaida,
  prazoEsgotado,
  PARADA_FINAL_MS,
  SAIDA_MS,
  fimDoScript,
  montarVeredito,
  resumoDoVeredito,
  escaparAnotacao,
  PREFIXO,
  DESCRICAO,
  MARCA_PROVISORIA,
  descricaoProvisoria,
  INSTRUCOES,
  CAPACIDADES,
  MAX_SPECS,
  JOB_MS,
  INSTALACAO_MS,
  FOLGA_MS,
  TETO_DO_SCRIPT_MS,
  RESERVA,
  custoDoLogin,
  custoDoCaminhoObrigatorio,
  custoDeLimparEvidencias,
  PREFIXO_EVIDENCIA,
  NAVEGADOR_MS,
  LANCAR_MS,
  FIXTURES_MS,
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
