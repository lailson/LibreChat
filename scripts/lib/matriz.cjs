/* Live compatibility matrix. No provider access here: the caller owns the tenant API. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { documentais, cobertura } = require('./casos.cjs');
const {
  corpoJson,
  ok2xx,
  apagarConversa,
  garantirVez,
  lerCorpoDoUpload,
  CABECALHO_PROPRIO,
} = require('./smoke.cjs');
const {
  conversar,
  TEMPOS,
  CAPACIDADES,
  carregarFixtures,
  contemFato,
} = require('./sentinelas.cjs');

const { precoDoModelo, reservaBusca } = require('./precos.cjs');
const CANARIO = 'https://app.labschat.ai';
const ROTA_CHAT = '**/api/agents/chat/*';
const MAX_CHAMADAS = 100;
const ROTULOS = {
  recusado_local: 'recusado pelo LabsChat',
  ok: 'ok',
  recusado_provedor: 'recusado pelo provedor',
  nao_suportado: 'não suportado na tela',
  nao_verificado: 'não verificado',
};

/** Never retain request bodies, arbitrary error objects, or more than one diagnostic line. */
function textoSeguro(value, segredos = []) {
  let texto = String(value ?? '');
  for (const segredo of segredos) {
    if (segredo) texto = texto.split(segredo).join('[redigido]');
  }
  return texto
    .split(/[\r\n]/)[0]
    .replace(/proj_\w+|org-\w+|\*{3,}\w*|AIza\S+|sk-ant-\S+/gi, '[redigido]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redigido]')
    .replace(/\b(?:sk-|sess-)[\w-]+/gi, '[redigido]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redigido]')
    .replace(
      /(?:password|senha|token|authorization|api[_ -]?key|(?:client[_ -]?)?request[_ -]?id)["']?\s*[:=]\s*[^\s,;]+/gi,
      '[redigido]',
    )
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/[|<>`]/g, ' ')
    .split('')
    .map((char) => (char.charCodeAt(0) < 32 ? ' ' : char))
    .join('')
    .slice(0, 240);
}

function erroProvedor(texto) {
  if (texto && typeof texto === 'object') return texto;
  for (const linha of [texto, ...String(texto ?? '').split('\n')]) {
    try {
      const erro = JSON.parse(linha);
      if (erro?.type || erro?.status) return erro;
    } catch {
      /* Text fallback below. */
    }
  }
  if (/@librechat\/agents/.test(String(texto))) return { type: 'agents_error', message: texto };
  for (const type of ['google_tool_conflict', 'token_balance', 'illegal_model_request'])
    if (String(texto).includes(type)) return { type, message: texto };
  return null;
}
function evidenciaBusca(resposta) {
  if (resposta?.attachments?.some((a) => a.web_search && Object.keys(a.web_search).length))
    return true;
  return (
    resposta?.content?.some(
      (p) =>
        ['web_search_call', 'web_search_tool_result'].includes(p.type) ||
        (p.type === 'tool_call' &&
          /web_search|google_search/.test(p.tool_call?.name ?? '') &&
          p.tool_call?.output != null) ||
        p.annotations?.some((a) =>
          ['url_citation', 'web_search_result_location'].includes(a.type),
        ) ||
        p.text?.annotations?.some((a) => a.type === 'url_citation'),
    ) ?? false
  );
}
function classificar(turno, { modelo, ferramenta, fato, busca = false, segredos = [] } = {}) {
  const erro = erroProvedor(turno?.erro);
  if (erro) {
    const status = Number.isInteger(erro.status) ? erro.status : undefined;
    const infra =
      ['token_balance', 'model_stream_stalled', 'model_stream_closed'].includes(erro.type) ||
      [401, 403, 429].includes(status) ||
      status >= 500;
    const provedor =
      !infra &&
      (erro.type === 'model_not_found' ||
        (['upstream_model_error', 'model_not_found'].includes(erro.type) &&
          [400, 422].includes(status)) ||
        (status === 404 &&
          (erro.type === 'model_not_found' ||
            /model_not_found/.test(erro.code ?? erro.message ?? ''))));
    const local =
      !infra &&
      (['google_tool_conflict', 'agents_error'].includes(erro.type) ||
        /@librechat\/agents/.test(erro.message ?? ''));
    let veredito = 'nao_verificado';
    if (provedor) veredito = 'recusado_provedor';
    else if (local) veredito = 'recusado_local';
    return {
      veredito,
      ...(status === undefined ? {} : { status }),
      detalhe: `${!provedor && !local ? 'infra: ' : ''}${textoSeguro(erro.message ?? erro.type, segredos) || 'Detalhe indisponível.'}`,
    };
  }
  if (!turno?.ok || turno.aberto || turno.encerrar || turno.erro)
    return {
      veredito: 'nao_verificado',
      detalhe: 'infra: turno não concluído; sem recusa de combinação identificada.',
    };
  if (!modelo || turno.resposta?.model !== modelo)
    return { veredito: 'nao_verificado', detalhe: 'Identidade do modelo não confirmada.' };
  if (
    ferramenta &&
    !turno.resposta?.content?.some(
      (c) =>
        c.type === 'tool_call' && c.tool_call?.name === ferramenta && c.tool_call.output != null,
    )
  )
    return { veredito: 'nao_verificado', detalhe: 'Sem execução salva da ferramenta solicitada.' };
  if (busca && !evidenciaBusca(turno.resposta))
    return { veredito: 'nao_verificado', detalhe: 'Sem evidência de busca nativa na resposta.' };
  if (fato && !contemFato(turno.texto, fato))
    return { veredito: 'nao_verificado', detalhe: 'Resposta não contém o fato da fixture.' };
  return { veredito: 'ok' };
}

function criarTeto(teto = 5) {
  if (!Number.isFinite(teto) || teto <= 0)
    throw new Error('O teto em USD deve ser finito e positivo.');
  teto = Math.min(teto, 10);
  let chamadas = 0;
  let gasto = 0;
  let esgotado = false;
  return {
    teto,
    get chamadas() {
      return chamadas;
    },
    get gasto() {
      return gasto;
    },
    get esgotado() {
      return esgotado;
    },
    reservar(custo) {
      if (!Number.isFinite(custo) || custo < 0) throw new Error('Estimativa inválida.');
      if (esgotado || chamadas >= MAX_CHAMADAS) {
        esgotado = true;
        return false;
      }
      if (gasto + custo > teto) return false;
      chamadas++;
      gasto += custo;
      esgotado = gasto >= teto || chamadas >= MAX_CHAMADAS;
      return true;
    },
  };
}

/** Versioned billing rates in USD / million tokens; default 6/6 is unknown. */
function estimar(preco, { entrada, saida, chamadas, adicional = 0 }) {
  if (
    ![preco?.prompt, preco?.completion, entrada, saida, chamadas, adicional].every(
      (n) => Number.isFinite(n) && n >= 0,
    )
  )
    return null;
  if (preco.prompt === 6 && preco.completion === 6) return null;
  const custo = (chamadas * (entrada * preco.prompt + saida * preco.completion)) / 1e6 + adicional;
  return Number.isFinite(custo) && entrada > 0 && saida > 0 && chamadas >= 1 ? custo : null;
}

function planejarCasos(
  spec,
  { web = false, esforcos = [], campoEsforco = 'reasoning_effort' } = {},
) {
  const comum = { suportado: true, parametros: {}, saida: 128, pergunta: 'Responda apenas OK.' };
  const funcao = {
    ...comum,
    origem: 'F01',
    ferramenta: 'calculator',
    pergunta: 'Use calculator para calcular 17*19. Responda só o resultado.',
  };
  return [
    { ...comum, id: 'preset', tipo: 'preset', parametros: { ...spec.preset } },
    { ...comum, id: 'simples' },
    { ...funcao, id: 'funcao' },
    { ...funcao, id: 'funcao_cc', origem: 'F02', parametros: { useResponsesApi: false } },
    {
      ...comum,
      id: 'web',
      suportado: web,
      parametros: { web_search: true },
      pergunta: 'Pesquise na web o título de https://example.com e responda em uma linha.',
    },
    ...(esforcos.length ? [] : [{ ...comum, id: 'raciocinio', suportado: false }]),
    ...esforcos.map((esforco) => ({
      ...funcao,
      origem: 'R01',
      id: `raciocinio-${esforco || 'auto'}`,
      saida: 1024,
      parametros: { [campoEsforco]: esforco },
    })),
    {
      ...comum,
      id: 'visao',
      suportado: true,
      fato: '8356',
      pergunta: 'Leia os quatro dígitos na imagem. Responda só o número.',
    },
    {
      ...comum,
      id: 'contexto',
      pergunta: CAPACIDADES.contexto.pergunta,
      fato: CAPACIDADES.contexto.fato,
    },
  ];
}

function relatorioMarkdown(relatorio) {
  const celula = (x) => textoSeguro(x, relatorio.segredos);
  return (
    '# Matriz ao vivo\n\n' +
    `Rodada ${relatorio.completa ? 'concluída' : 'incompleta'}.\n\n` +
    `Teto: US$ ${relatorio.teto}; reserva estimada: US$ ${relatorio.reservado.toFixed(6)}.\n\n` +
    (relatorio.erro ? `**Erro:** ${celula(relatorio.erro)}\n\n` : '') +
    `Gerações reservadas: ${relatorio.chamadas ?? 0}/${relatorio.maxChamadas ?? MAX_CHAMADAS}.\n\n` +
    'As reservas incluem todas as tentativas, mesmo falhas; não são uma fatura do provedor.\n\n' +
    '| Modelo (spec) | Caso | Veredito | Status | Detalhe |\n| --- | --- | --- | --- | --- |\n' +
    relatorio.celulas
      .map(
        (c) =>
          `| ${celula(c.spec)} | ${c.caso} | ${ROTULOS[c.veredito]} | ${c.status ?? ''} | ${c.preco_estimado ? 'preco_estimado; ' : ''}${celula(c.detalhe)} ${celula(c.tentativas?.map((t) => `${t.esforco}: ${ROTULOS[t.veredito]} ${t.status ?? ''}`).join('; '))} |`,
      )
      .join('\n') +
    '\n\n' +
    '## Próxima rodada\n\n' +
    (relatorio.proximaRodada ?? [])
      .map((c) => `- ${celula(c.spec)} / ${c.caso} (${c.grupo}): ${celula(c.motivo)}`)
      .join('\n') +
    '\n\n' +
    (relatorio.limpeza.length
      ? '**Limpeza incompleta:** ' + relatorio.limpeza.map(celula).join('; ')
      : 'Limpeza concluída.') +
    '\n' +
    (relatorio.cobertura
      ? '\n## Cobertura documental (25/11/2026)\n\n| Item | Cobertura | Motivo |\n| --- | --- | --- |\n' +
        [...relatorio.cobertura.invalidas, ...relatorio.cobertura.empiricas]
          .map(
            (c) =>
              `| ${c.id} | ${c.estado === 'coberta' ? 'coberta' : 'não coberta'} | ${celula(c.motivo)} |`,
          )
          .join('\n') +
        '\n'
      : '')
  );
}

const SPEC_PERMITIDA = new Set([
  'group',
  'name',
  'label',
  'description',
  'iconURL',
  'showIconInMenu',
  'showIconInHeader',
  'default',
  'preset',
]);
const PRESET_PERMITIDO = new Set([
  'iconURL',
  'endpoint',
  'model',
  'modelLabel',
  'endpointType',
  'useResponsesApi',
  'web_search',
  'reasoning_effort',
  'reasoning_summary',
  'reasoning_mode',
  'reasoning_context',
  'verbosity',
  'effort',
  'thinking',
  'thinkingBudget',
  'thinkingLevel',
  'temperature',
  'top_p',
  'topP',
  'topK',
  'max_tokens',
  'maxOutputTokens',
  'maxContextTokens',
  'imageDetail',
  'frequency_penalty',
  'presence_penalty',
  'promptPrefix',
  'system',
  'resendFiles',
  'artifacts',
  'greeting',
]);
function presetPermitido(spec) {
  return (
    Object.keys(spec).every((k) => SPEC_PERMITIDA.has(k)) &&
    !!spec.preset &&
    Object.keys(spec.preset).every((k) => PRESET_PERMITIDO.has(k))
  );
}
function interceptarGeracao(request, spec, tipo) {
  const endpoint = tipo === 'preset' ? spec.preset.endpoint : 'agents';
  return (
    request.method() === 'POST' &&
    !request.headers()[CABECALHO_PROPRIO] &&
    new URL(request.url()).pathname === `/api/agents/chat/${encodeURIComponent(endpoint)}` &&
    !['abort', 'resume', 'queued-turns', 'active', 'stream'].includes(endpoint)
  );
}
function criarRotaTemporaria({ spec, tipo, caso, imagem = () => null, observada = () => {} }) {
  return async (route) => {
    const request = route.request();
    const caminho = new URL(request.url()).pathname;
    if (
      request.method() !== 'POST' ||
      request.headers()[CABECALHO_PROPRIO] ||
      !/^\/api\/agents\/chat\/[^/]+$/.test(caminho) ||
      /^\/api\/agents\/chat\/(abort|resume|queued-turns)$/.test(caminho)
    )
      return route.continue();
    if (!interceptarGeracao(request, spec, tipo)) return route.abort();
    const body = request.postDataJSON();
    if (tipo === 'visao' && !body.files?.some((file) => file.file_id === imagem()?.file_id)) {
      await route.abort();
      return;
    }
    observada();
    // Temporary turns skip title-model calls (agents/title.js).
    await route.continue({
      postData: JSON.stringify({
        ...body,
        ...(tipo === 'preset' ? spec.preset : { web_search: caso.parametros?.web_search === true }),
        max_tokens: caso.saida,
        maxOutputTokens: caso.saida,
        maxContextTokens: caso.entrada ?? 8192,
        isTemporary: true,
        ephemeralAgent: {},
      }),
    });
  };
}
/** Preserve the recorded response shape; redact secrets recursively without truncating evidence. */
function redigirCorpo(value, segredos = []) {
  if (Array.isArray(value)) return value.map((v) => redigirCorpo(v, segredos));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        /^(password|senha|authorization|accessToken|refreshToken|token|api[_-]?key|user|user_?id|conversation_?id|(?:parent|response)?message_?id|(?:client)?request_?id|trace_?id|correlation_?id|filepath|_?id)$/i.test(
          k,
        )
          ? '[redigido]'
          : redigirCorpo(v, segredos),
      ]),
    );
  if (typeof value !== 'string') return value;
  // Persisted error parts can contain JSON inside a string: preserve that contract.
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object') return JSON.stringify(redigirCorpo(parsed, segredos));
  } catch {
    /* Plain message text is redacted below. */
  }
  for (const segredo of segredos) if (segredo) value = value.split(segredo).join('[redigido]');
  return value
    .replace(
      /\b[a-f0-9]{24}\b|\b[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\b/gi,
      '[redigido]',
    )
    .replace(
      /Bearer\s+\S+|proj_\w+|org-\w+|\*{3,}\w*|AIza\S+|sk-ant-\S+|\b(?:sk-|sess-)[\w-]+|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/gi,
      '[redigido]',
    )
    .replace(
      /(?:password|senha|token|authorization|api[_ -]?key|(?:client[_ -]?)?request[_ -]?id)["']?\s*[:=]\s*[^\s,;]+/gi,
      '[redigido]',
    )
    .replace(/https?:\/\/[^\s"<>]+/gi, '[url]');
}
function modeloPermitido(spec, modelos) {
  return modelos?.[spec.preset?.endpoint]?.includes(spec.preset?.model) === true;
}
async function executarMatriz({
  catalogo,
  specs = [],
  casos = 'documentais',
  modelos,
  permissaoBusca = false,
  preco = precoDoModelo,
  teto = 5,
  descobrir,
  executar,
  fim = Infinity,
  segredos = [],
  progresso = () => {},
}) {
  if (!['documentais', 'base', 'todos'].includes(casos)) throw new Error('Grupo de casos inválido');
  const selecionadas =
    typeof specs === 'string'
      ? specs
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : specs;
  if (selecionadas.some((name) => !catalogo.some((s) => s.name === name)))
    throw new Error('Spec desconhecida no filtro');
  const orcamento = criarTeto(teto);
  const relatorio = {
    versao: 3,
    selecao: { specs: selecionadas, casos },
    proximaRodada: [],
    completa: false,
    criadoEm: new Date().toISOString(),
    teto: orcamento.teto,
    maxChamadas: MAX_CHAMADAS,
    chamadas: 0,
    reservado: 0,
    celulas: [],
    limpeza: [],
  };
  let encerrado = false;
  const descobertas = new Map();
  for (const prioridade of ['producao', 'sem_busca', 'com_busca', 'base']) {
    const grupo = prioridade === 'base' ? 'base' : 'documentais';
    for (const spec of catalogo) {
      const preset = spec.preset ?? {};
      const permitido = modeloPermitido(spec, modelos);
      let controles = {},
        descobertaFalhou = false;
      const selecionado =
        (!selecionadas.length || selecionadas.includes(spec.name)) &&
        (casos === 'todos' || casos === grupo);
      if (descobertas.has(spec.name)) controles = descobertas.get(spec.name);
      if (
        !descobertas.has(spec.name) &&
        grupo === 'base' &&
        selecionado &&
        permitido &&
        !encerrado &&
        !orcamento.esgotado &&
        Date.now() + 300000 < fim
      ) {
        try {
          controles = await descobrir(spec);
          descobertas.set(spec.name, controles);
        } catch (e) {
          descobertaFalhou = true;
          if (e.limpeza) {
            relatorio.limpeza.push('Agente de descoberta não apagado.');
            encerrado = true;
          }
        }
      }
      const base = planejarCasos(spec, controles);
      const empirica = spec.name === 'sabiazinho-4' && casos !== 'base';
      const plano =
        grupo === 'documentais'
          ? [...documentais(spec), ...(empirica ? base.filter((c) => c.id === 'funcao_cc') : [])]
          : base.filter((c) => !empirica || c.id !== 'funcao_cc');
      for (const caso of plano) {
        const confirmado = ['D01', 'D02'].includes(caso.origem);
        let faixa = caso.parametros.web_search === true ? 'com_busca' : 'sem_busca';
        if (confirmado) faixa = 'producao';
        if (grupo === 'documentais' && prioridade !== faixa) continue;
        const celula = {
          spec: textoSeguro(spec.name, segredos),
          modelo: textoSeguro(preset.model, segredos),
          endpoint: textoSeguro(preset.endpoint, segredos),
          caso: caso.id,
          grupo,
          origem: caso.origem,
          parametros: caso.parametros,
          omitidos: caso.omitir,
          veredito: 'nao_verificado',
        };
        // Never serialize an entire preset (which may contain instructions or credentials).
        if (caso.tipo === 'preset') delete celula.parametros;
        relatorio.celulas.push(celula);
        if (!selecionado) {
          celula.detalhe = 'fora da seleção';
          continue;
        }
        if (orcamento.esgotado) {
          celula.detalhe = 'teto';
          continue;
        }
        if (encerrado) {
          celula.detalhe = 'execução interrompida';
          continue;
        }
        if (Date.now() + 300000 >= fim) {
          celula.detalhe = 'tempo';
          continue;
        }
        if (!permitido) {
          celula.detalhe = 'modelo ausente em /api/models do endpoint';
          continue;
        }
        if (descobertaFalhou) {
          celula.detalhe = 'não foi possível inspecionar os controles';
          continue;
        }
        if (!caso.suportado) {
          celula.veredito = 'nao_suportado';
          continue;
        }
        if (caso.tipo === 'preset' && !presetPermitido(spec)) {
          celula.detalhe = 'preset com chave não permitida';
          continue;
        }
        const busca = caso.parametros.web_search === true;
        if (busca && !permissaoBusca) {
          celula.detalhe = 'sem permissão de busca';
          continue;
        }
        const tarifa = preco(preset.model);
        celula.preco_estimado = tarifa?.preco_estimado === true;
        const custo = estimar(tarifa, {
          entrada: 8192,
          saida: caso.saida,
          chamadas: 4,
          adicional: busca ? reservaBusca(spec) : 0,
        });
        if (custo == null) {
          celula.detalhe = 'preço versionado desconhecido';
          continue;
        }
        if (!orcamento.reservar(custo)) {
          celula.detalhe = 'teto';
          continue;
        }
        celula.reservaUSD = custo;
        relatorio.reservado = orcamento.gasto;
        relatorio.chamadas = orcamento.chamadas;
        try {
          const visual = (caso.tipo ?? caso.id) === 'visao';
          const resultado = await executar(spec, {
            ...caso,
            ...(visual
              ? {
                  fato: '8356',
                  pergunta: 'Leia os quatro dígitos na imagem. Responda só o número.',
                }
              : {}),
            entrada: 8192,
          });
          Object.assign(
            celula,
            classificar(resultado.turno, {
              modelo: resultado.modelo,
              ferramenta: caso.ferramenta,
              fato: visual ? '8356' : caso.fato,
              busca,
              segredos,
            }),
          );
          if (resultado.motivo) {
            celula.veredito = 'nao_verificado';
            celula.detalhe = textoSeguro(resultado.motivo, segredos);
          }
          relatorio.limpeza.push(...(resultado.limpeza ?? []).map((s) => textoSeguro(s, segredos)));
          encerrado =
            resultado.turno?.encerrar ||
            resultado.limpeza?.length > 0 ||
            /illegal_model_request|token_balance/.test(JSON.stringify(resultado.turno?.erro));
        } catch (e) {
          Object.assign(celula, classificar({ erro: e.message }, { segredos }));
          encerrado = true;
        }
        relatorio.cobertura = cobertura(relatorio.celulas);
        progresso(relatorio);
      }
    }
  }
  relatorio.proximaRodada = relatorio.celulas
    .filter((c) => c.veredito === 'nao_verificado')
    .map((c) => ({ spec: c.spec, caso: c.caso, grupo: c.grupo, motivo: c.detalhe }));
  relatorio.cobertura = cobertura(relatorio.celulas);
  relatorio.completa = true;
  return relatorio;
}

/** One disposable private agent per cell, never adopt or edit an existing agent. */
function executorDoTenant({
  page,
  api,
  urlAlvo,
  fim,
  enforced = false,
  modelos,
  conversarFn = conversar,
  gravarMensagens,
  segredos = [],
}) {
  const proprios = new Set();
  return async (spec, caso) => {
    const limpeza = [];
    const tipo = caso.tipo ?? caso.id;
    if (tipo === 'preset' && !presetPermitido(spec))
      return { motivo: 'preset com chave não permitida', limpeza };
    if (!modeloPermitido(spec, modelos))
      return { motivo: 'modelo ausente em /api/models do endpoint', limpeza };
    if (enforced && tipo !== 'preset')
      return { motivo: 'modelSpecs.enforce impede o agente temporário', limpeza };
    let agente;
    let arquivo;
    let fileId;
    let uploadIncerto = false;
    let turno;
    const apiDaCelula = async (method, caminho, opts) => {
      const resposta = await api(method, caminho, opts);
      if (gravarMensagens && method === 'GET' && caminho.startsWith('/api/messages/')) {
        const corpo = corpoJson(resposta);
        if (corpo != null) await gravarMensagens(spec, caso, redigirCorpo(corpo, segredos));
      }
      return resposta;
    };
    const rota = ROTA_CHAT;
    let interceptada = false;
    const capturarUpload = (request) => {
      if (
        tipo !== 'visao' ||
        request.method() !== 'POST' ||
        !['/api/files', '/api/files/images'].includes(new URL(request.url()).pathname)
      )
        return;
      fileId = request.postData()?.match(/name="file_id"\r\n\r\n([0-9a-f-]{36})/i)?.[1] ?? fileId;
    };
    page.on('request', capturarUpload);
    const temporaria = criarRotaTemporaria({
      spec,
      tipo,
      caso,
      imagem: () => arquivo,
      observada: () => {
        interceptada = true;
      },
    });
    await page.route(rota, temporaria);
    try {
      const preset = spec.preset;
      // Explicit allowlist: never inherit tools, memory, MCP, credentials or side effects.
      const parametros = {};
      for (const key of [
        'useResponsesApi',
        'reasoning_effort',
        'effort',
        'thinking',
        'thinkingBudget',
        'thinkingLevel',
        'imageDetail',
        'reasoning_summary',
        'verbosity',
      ]) {
        if (preset[key] != null) parametros[key] = preset[key];
      }
      Object.assign(parametros, caso.parametros, {
        max_tokens: caso.saida,
        maxOutputTokens: caso.saida,
        maxContextTokens: caso.entrada ?? 8192,
      });
      for (const key of caso.omitir ?? []) delete parametros[key];
      const ferramentas = caso.ferramenta ? [caso.ferramenta] : [];
      if (tipo !== 'preset') {
        const criado = await api('POST', '/api/agents', {
          timeoutMs: 10000,
          json: {
            name: `zz-matriz-${crypto.randomUUID()}`,
            description: 'Teste automático temporário; não compartilhar.',
            instructions:
              'Responda de forma curta. Use apenas a ferramenta solicitada, no máximo uma vez.',
            provider: preset.endpoint,
            model: preset.model,
            model_parameters: parametros,
            recursion_limit: 4,
            tools: ferramentas,
          },
        });
        agente = ok2xx(criado) ? corpoJson(criado) : null;
        if (!agente?.id) {
          limpeza.push(
            'Criação do agente sem confirmação; conferir agentes zz-matriz da conta smoke.',
          );
          return { motivo: 'não foi possível criar o agente temporário', limpeza };
        }
        const leitura = await api('GET', `/api/agents/${encodeURIComponent(agente.id)}/expanded`, {
          timeoutMs: 10000,
        });
        const confirmado = ok2xx(leitura) ? corpoJson(leitura) : null;
        if (
          confirmado?.model !== preset.model ||
          confirmado?.recursion_limit !== 4 ||
          (caso.omitir ?? []).some(
            (key) =>
              confirmado.model_parameters?.[key] != null && confirmado.model_parameters[key] !== '',
          ) ||
          ferramentas.some((tool) => !confirmado?.tools?.includes(tool)) ||
          confirmado?.tools?.some((tool) => !ferramentas.includes(tool)) ||
          confirmado?.provider !== preset.endpoint ||
          Object.entries(parametros).some(
            ([key, value]) =>
              JSON.stringify(confirmado.model_parameters?.[key]) !== JSON.stringify(value),
          )
        ) {
          return { motivo: 'modelo/parâmetros do agente não confirmados após criar', limpeza };
        }
      }
      if (caso.id === 'contexto') {
        fileId = crypto.randomUUID();
        const upload = await api('POST', '/api/files', {
          timeoutMs: 30000,
          multipart: {
            antes: { endpoint: 'agents' },
            arquivo: {
              nome: 'matriz-contexto.txt',
              conteudo: carregarFixtures(['contexto']).contexto.conteudo,
              tipo: 'text/plain',
            },
            depois: { file_id: fileId, agent_id: agente.id, tool_resource: 'context' },
          },
        });
        const lido = lerCorpoDoUpload(upload.corpo ?? '', upload.tipo ?? '');
        arquivo = lido.dados;
        if (!ok2xx(upload) || lido.erro || !arquivo?.file_id)
          return { motivo: 'upload da fixture não confirmado', limpeza };
      }
      turno = await conversarFn(page, apiDaCelula, {
        urlAlvo,
        consulta: new URLSearchParams(
          tipo === 'preset' ? { spec: spec.name } : { agent_id: agente.id },
        ).toString(),
        pergunta: caso.pergunta,
        prazoMs: 60000,
        fim,
        proprios,
        preparar:
          tipo === 'visao'
            ? async () => {
                // Use the image input directly, never the 'load as text' OCR route.
                uploadIncerto = true;
                const input = page.locator('form input[type="file"][multiple]').first();
                const uploaded = page.waitForResponse(
                  (r) =>
                    ['/api/files', '/api/files/images'].includes(new URL(r.url()).pathname) &&
                    r.request().method() === 'POST',
                  { timeout: 30000 },
                );
                // Attach a handler immediately so a failed chooser cannot leave an unhandled rejection.
                const received = uploaded.catch(() => null);
                await input.setInputFiles({
                  name: 'matriz-visao.png',
                  mimeType: 'image/png',
                  buffer: fs.readFileSync(path.join(__dirname, '../sentinelas/fixtures/visao.png')),
                });
                const response = await received;
                if (!response) throw new Error('Upload de imagem não confirmado');
                const lido = lerCorpoDoUpload(
                  await response.text(),
                  response.headers()['content-type'] ?? '',
                );
                arquivo = lido.dados;
                uploadIncerto = !arquivo?.file_id;
                if (!response.ok() || lido.erro || !arquivo?.file_id)
                  throw new Error('Upload de imagem não confirmado');
              }
            : undefined,
      });
      return {
        turno,
        modelo: tipo === 'preset' ? spec.preset.model : agente.id,
        limpeza,
        ...(!interceptada ? { motivo: 'rota temporária não interceptada' } : {}),
      };
    } finally {
      page.off('request', capturarUpload);
      await page.unroute(rota, temporaria).catch(() => {
        limpeza.push('Não foi possível remover a rota temporária.');
      });
      if (turno?.conversaId) proprios.add(turno.conversaId);
      const parado = await garantirVez(page, api, proprios, TEMPOS, Date.now() + 30000).catch(
        () => ({ ok: false }),
      );
      if (!parado.ok) limpeza.push('Não foi possível encerrar a geração desta rodada.');
      for (const id of proprios) {
        const aviso = await apagarConversa(api, id, 5000);
        if (aviso) limpeza.push('Conversa temporária não apagada: ' + id);
      }
      proprios.clear();
      if (agente?.id) {
        const r = await api('DELETE', `/api/agents/${encodeURIComponent(agente.id)}`, {
          timeoutMs: 10000,
        });
        if (!ok2xx(r)) limpeza.push('Agente temporário não apagado: ' + agente.id);
      }
      if (uploadIncerto)
        limpeza.push('Upload de imagem sem confirmação; conferir arquivos da conta smoke.');
      if (fileId || arquivo?.file_id) {
        const lista = await api('GET', '/api/files', { timeoutMs: 10000 });
        const files = ok2xx(lista) ? corpoJson(lista) : null;
        if (!Array.isArray(files)) limpeza.push('Não foi possível conferir a limpeza da fixture.');
        else {
          const meus = files.filter(
            (f) =>
              f.file_id === arquivo?.file_id || f.file_id === fileId || f.temp_file_id === fileId,
          );
          if (meus.length) {
            const r = await api('DELETE', '/api/files', {
              timeoutMs: 10000,
              json: { files: meus.map(({ file_id, filepath }) => ({ file_id, filepath })) },
            });
            if (!ok2xx(r)) limpeza.push('Fixture temporária não apagada.');
          }
        }
      }
    }
  };
}

module.exports = {
  CANARIO,
  ROTA_CHAT,
  modeloPermitido,
  presetPermitido,
  interceptarGeracao,
  criarRotaTemporaria,
  redigirCorpo,
  classificar,
  textoSeguro,
  criarTeto,
  estimar,
  planejarCasos,
  relatorioMarkdown,
  executarMatriz,
  executorDoTenant,
};

const traducoes = ['en', 'pt-BR'].map((lang) =>
  require(`../../client/src/locales/${lang}/translation.json`),
);
function nomesEsforco() {
  const nomes = {};
  for (const value of ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
    const key = `com_ui_${value || 'auto'}`;
    nomes[value] = value;
    for (const t of traducoes) if (t[key]) nomes[t[key].toLowerCase()] = value;
  }
  return nomes;
}
/** Discover in the agent builder, whose controls differ from the conversation panel. */
async function descobrirControles(page, urlAlvo, spec, { api, modelos, config = {} }) {
  if (!modeloPermitido(spec, modelos)) throw new Error('Modelo indisponível');
  const created = await api('POST', '/api/agents', {
    timeoutMs: 10000,
    json: {
      name: `zz-matriz-${crypto.randomUUID()}`,
      provider: spec.preset.endpoint,
      model: spec.preset.model,
      model_parameters: {},
      tools: [],
      recursion_limit: 4,
    },
  });
  const agent = ok2xx(created) ? corpoJson(created) : null;
  if (!agent?.id) {
    const e = new Error('Criação de descoberta sem confirmação');
    e.limpeza = true;
    throw e;
  }
  let resultado, falha;
  try {
    await page.goto(`${urlAlvo}/c/new?${new URLSearchParams({ agent_id: agent.id })}`, {
      waitUntil: 'domcontentloaded',
      timeout: 45000,
    });
    await page.waitForSelector('#prompt-textarea', { timeout: 45000 });
    await page.waitForFunction(
      () => !new URLSearchParams(window.location.search).has('agent_id'),
      null,
      { timeout: 10000 },
    );
    const painel = page.locator('[data-testid="nav-panel-agents"]');
    await painel.waitFor({ state: 'visible', timeout: 10000 });
    if ((await painel.getAttribute('aria-pressed')) !== 'true') await painel.click();
    const provider = page.locator('button#provider');
    await provider.waitFor({ state: 'visible', timeout: 10000 });
    await page.waitForFunction(
      (model) => document.querySelector('button#provider')?.title === model,
      spec.preset.model,
      { timeout: 10000 },
    );
    await provider.click();
    await page.locator('#model-label').waitFor({ state: 'visible', timeout: 10000 });
    // Wait for the settings area, not just the tab: labels can mount before controls.
    await page
      .locator(
        '#max_tokens-dynamic-input, #maxOutputTokens-dynamic-input, #maxOutputTokens-dynamic-setting-input-number',
      )
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });
    const switchWeb = page.locator('#web_search-dynamic-switch');
    const web = (await switchWeb.isVisible()) && (await switchWeb.isEnabled());
    const esforcos = [];
    let campoEsforco;
    for (const campo of ['reasoning_effort', 'effort', 'thinkingLevel']) {
      const slider = page.locator(`#${campo}-dynamic-setting-slider [role="slider"]`);
      if (!(await slider.isVisible())) continue;
      campoEsforco = campo;
      await slider.press('Home');
      const nomes = nomesEsforco();
      for (let i = 0; i < 10; i++) {
        const label = (
          await page.locator(`#${campo}-dynamic-setting-input`).inputValue()
        ).toLowerCase();
        if (!Object.hasOwn(nomes, label)) throw new Error('Rótulo de esforço desconhecido');
        if (!esforcos.includes(nomes[label])) esforcos.push(nomes[label]);
        await slider.press('ArrowRight');
      }
      break;
    }
    resultado = {
      web,
      esforcos,
      campoEsforco,
      painelConversa: config.interface?.parameters !== false,
    };
  } catch (e) {
    falha = e;
  } finally {
    const removed = await api('DELETE', `/api/agents/${encodeURIComponent(agent.id)}`, {
      timeoutMs: 10000,
    }).catch(() => ({ status: 0 }));
    if (!ok2xx(removed)) {
      const e = new Error('Limpeza da descoberta falhou');
      e.limpeza = true;
      falha = e;
    }
  }
  if (falha) throw falha;
  return resultado;
}
module.exports.descobrirControles = descobrirControles;
module.exports.nomesEsforco = nomesEsforco;
