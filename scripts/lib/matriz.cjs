/* Live compatibility matrix. No provider access here: the caller owns the tenant API. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { documentais, cobertura } = require('./casos.cjs');
const { corpoJson, ok2xx, apagarConversa, garantirVez, lerCorpoDoUpload } = require('./smoke.cjs');
const {
  conversar,
  TEMPOS,
  CAPACIDADES,
  carregarFixtures,
  contemFato,
} = require('./sentinelas.cjs');

const ROTULOS = {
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
    .replace(/Bearer\s+\S+/gi, 'Bearer [redigido]')
    .replace(/\b(?:sk-|sess-)[\w-]+/gi, '[redigido]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redigido]')
    .replace(
      /(?:password|senha|token|authorization|api[_ -]?key)["']?\s*[:=]\s*[^\s,;]+/gi,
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
  for (const linha of [texto, ...String(texto ?? '').split('\n')]) {
    try {
      const erro = JSON.parse(linha);
      if (
        [
          'upstream_model_error',
          'model_rate_limit',
          'model_stream_closed',
          'model_stream_stalled',
        ].includes(erro?.type)
      )
        return erro;
    } catch {
      /* Persisted fallback text is not provider evidence. */
    }
  }
  return null;
}

function classificar(turno, { modelo, ferramenta, fato, segredos = [] } = {}) {
  const erro = erroProvedor(turno?.erro);
  if (erro) {
    const status = Number.isInteger(erro.status) ? erro.status : undefined;
    return {
      veredito: [400, 422].includes(status) ? 'recusado_provedor' : 'nao_verificado',
      ...(status === undefined ? {} : { status }),
      detalhe:
        textoSeguro(erro.message, segredos) ||
        'O app não divulgou a linha do provedor; detalhe indisponível.',
    };
  }
  if (!turno?.ok || turno.aberto || turno.encerrar || turno.erro)
    return {
      veredito: 'nao_verificado',
      detalhe: 'Turno não concluído; sem recusa estruturada do provedor.',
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
  if (fato && !contemFato(turno.texto, fato))
    return { veredito: 'nao_verificado', detalhe: 'Resposta não contém o fato da fixture.' };
  return { veredito: 'ok' };
}

function criarTeto(teto = 5) {
  if (!Number.isFinite(teto) || teto <= 0)
    throw new Error('O teto em USD deve ser finito e positivo.');
  let gasto = 0;
  let esgotado = false;
  return {
    get gasto() {
      return gasto;
    },
    get esgotado() {
      return esgotado;
    },
    reservar(custo) {
      if (!Number.isFinite(custo) || custo < 0) throw new Error('Estimativa inválida.');
      if (esgotado || gasto + custo > teto) {
        esgotado = true;
        return false;
      }
      gasto += custo;
      esgotado = gasto >= teto;
      return true;
    },
  };
}

/** Rates from /api/endpoints/token-config are USD / million tokens. No fallback prices. */
function estimar(preco, { entrada, saida, chamadas, adicional = 0 }) {
  if (
    ![preco?.prompt, preco?.completion, entrada, saida, chamadas, adicional].every(
      (n) => Number.isFinite(n) && n >= 0,
    )
  )
    return null;
  const custo = (chamadas * (entrada * preco.prompt + saida * preco.completion)) / 1e6 + adicional;
  return Number.isFinite(custo) && entrada > 0 && saida > 0 && chamadas >= 1 ? custo : null;
}

function planejarCasos(
  spec,
  { web = false, esforco, campoEsforco = 'reasoning_effort', visao = false } = {},
) {
  const comum = { suportado: true, parametros: {}, saida: 128, pergunta: 'Responda apenas OK.' };
  return [
    { ...comum, id: 'simples' },
    {
      ...comum,
      id: 'funcao',
      ferramenta: 'calculator',
      parametros: { useResponsesApi: false },
      pergunta: 'Use calculator para calcular 17*19. Responda só o resultado.',
    },
    {
      ...comum,
      id: 'web',
      suportado: web,
      parametros: { web_search: true },
      pergunta: 'Pesquise na web o título de https://example.com e responda em uma linha.',
    },
    {
      ...comum,
      id: 'raciocinio',
      suportado: Boolean(esforco),
      ferramenta: 'calculator',
      saida: 1024,
      parametros: { [campoEsforco]: esforco },
      campoEsforco,
      pergunta: 'Use calculator para calcular 17*19. Responda só o resultado.',
    },
    {
      ...comum,
      id: 'visao',
      suportado: visao,
      pergunta: 'Qual a cor do pixel da imagem? Responda uma palavra.',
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
    'As reservas incluem todas as tentativas, mesmo falhas; não são uma fatura do provedor.\n\n' +
    '| Modelo (spec) | Caso | Veredito | Status | Detalhe |\n| --- | --- | --- | --- | --- |\n' +
    relatorio.celulas
      .map(
        (c) =>
          `| ${celula(c.spec)} | ${c.caso} | ${ROTULOS[c.veredito]} | ${c.status ?? ''} | ${celula(c.detalhe)} ${celula(c.tentativas?.map((t) => `${t.esforco}: ${ROTULOS[t.veredito]} ${t.status ?? ''}`).join('; '))} |`,
      )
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

/** Six cells per catalog entry, serial calls, reserve before provisioning or generating. */
async function executarMatriz({
  catalogo,
  tokenConfig,
  teto = 5,
  descobrir,
  executar,
  fim = Infinity,
  segredos = [],
  progresso = () => {},
}) {
  const orcamento = criarTeto(teto);
  const relatorio = {
    versao: 1,
    completa: false,
    criadoEm: new Date().toISOString(),
    teto,
    reservado: 0,
    celulas: [],
    limpeza: [],
  };
  let encerrado = false;
  for (const spec of catalogo) {
    let controles = {};
    let descobertaFalhou = false;
    if (!encerrado && !orcamento.esgotado && Date.now() + 300000 < fim) {
      try {
        controles = await descobrir(spec);
      } catch {
        descobertaFalhou = true;
      }
    }
    const preset = spec.preset ?? {};
    // Native runtime aliases match resolveModelCatalogKey; custom names remain exact.
    const aliases = { vertexai: 'google' };
    const precos = tokenConfig[preset.endpoint] ?? tokenConfig[aliases[preset.endpoint]];
    for (const caso of [...documentais(spec), ...planejarCasos(spec, controles)]) {
      const celula = {
        spec: textoSeguro(spec.name, segredos),
        modelo: textoSeguro(preset.model, segredos),
        endpoint: textoSeguro(preset.endpoint, segredos),
        caso: caso.id,
        ...(caso.origem
          ? { origem: caso.origem, parametros: caso.parametros, omitidos: caso.omitir }
          : {}),
        veredito: 'nao_verificado',
      };
      relatorio.celulas.push(celula);
      if (orcamento.esgotado) {
        celula.detalhe = 'teto';
        continue;
      }
      if (encerrado) {
        celula.detalhe = 'execução interrompida; geração ou limpeza pendente';
        continue;
      }
      if (Date.now() + 300000 >= fim) {
        celula.detalhe = 'tempo';
        continue;
      }
      if (descobertaFalhou) {
        celula.detalhe = 'não foi possível inspecionar os controles';
        continue;
      }
      if (!preset.endpoint || !preset.model || preset.endpoint === 'agents') {
        celula.detalhe = 'spec sem modelo de provedor direto';
        continue;
      }
      if (!caso.suportado) {
        celula.veredito = 'nao_suportado';
        continue;
      }
      // Bound the agent context to 8K (or the smaller catalog window), reserving
      // four inferences including system instructions, image and tool results.
      const custo = estimar(precos?.[preset.model], {
        entrada: Math.min(precos?.[preset.model]?.context, 8192),
        saida: caso.saida,
        chamadas: 4,
        adicional: caso.parametros.web_search === true ? 0.1 : 0,
      });
      if (custo == null) {
        celula.detalhe = 'catálogo sem preço/contexto completo';
        continue;
      }
      const esforcos =
        caso.id === 'raciocinio' && controles.esforcos?.length
          ? controles.esforcos
          : [caso.parametros[caso.campoEsforco]];
      for (const esforco of esforcos) {
        if (Date.now() + 300000 >= fim || !orcamento.reservar(custo)) {
          celula.veredito = 'nao_verificado';
          celula.detalhe = orcamento.esgotado ? 'teto' : 'tempo';
          break;
        }
        celula.reservaUSD = (celula.reservaUSD ?? 0) + custo;
        relatorio.reservado = orcamento.gasto;
        const tentativa =
          caso.id === 'raciocinio'
            ? { ...caso, parametros: { ...caso.parametros, [caso.campoEsforco]: esforco } }
            : caso;
        try {
          const resultado = await executar(spec, {
            ...tentativa,
            entrada: Math.min(precos[preset.model].context, 8192),
          });
          const veredito = classificar(resultado.turno, {
            modelo: resultado.modelo,
            ferramenta: caso.ferramenta,
            fato: caso.fato,
            segredos,
          });
          delete celula.status;
          delete celula.detalhe;
          Object.assign(celula, veredito);
          if (resultado.motivo) celula.detalhe = textoSeguro(resultado.motivo, segredos);
          if (caso.id === 'raciocinio') {
            celula.tentativas ??= [];
            celula.tentativas.push({ esforco, ...veredito });
            if (veredito.veredito === 'ok') celula.detalhe = `menor esforço aceito: ${esforco}`;
          }
          relatorio.limpeza.push(...(resultado.limpeza ?? []).map((s) => textoSeguro(s, segredos)));
          encerrado = resultado.turno?.encerrar || resultado.limpeza?.length > 0;
        } catch {
          celula.veredito = 'nao_verificado';
          celula.detalhe = 'erro do executor; execução interrompida';
          encerrado = true;
        }
        relatorio.cobertura = cobertura(relatorio.celulas);
        progresso(relatorio);
        if (encerrado || celula.veredito !== 'recusado_provedor') break;
      }
    }
  }
  relatorio.cobertura = cobertura(relatorio.celulas);
  relatorio.completa = true;
  return relatorio;
}

/** One disposable private agent per cell, never adopt or edit an existing agent. */
function executorDoTenant({ page, api, urlAlvo, fim, enforced = false, conversarFn = conversar }) {
  const proprios = new Set();
  return async (spec, caso) => {
    const limpeza = [];
    const tipo = caso.tipo ?? caso.id;
    if (enforced) return { motivo: 'modelSpecs.enforce impede o agente temporário', limpeza };
    let agente;
    let arquivo;
    let fileId;
    let uploadIncerto = false;
    let turno;
    const rota = '**/api/agents/chat';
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
    const temporaria = async (route) => {
      const request = route.request();
      if (request.method() !== 'POST') return route.continue();
      const body = request.postDataJSON();
      if (tipo === 'visao' && !body.files?.some((file) => file.file_id === arquivo?.file_id)) {
        await route.abort();
        return;
      }
      // Temporary turns skip title-model calls (agents/title.js).
      await route.continue({
        postData: JSON.stringify({ ...body, isTemporary: true, ephemeralAgent: {} }),
      });
    };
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
      if (tipo === 'visao') ferramentas.push('image_vision');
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
      turno = await conversarFn(page, api, {
        urlAlvo,
        consulta: new URLSearchParams({ agent_id: agente.id }).toString(),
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
                  name: 'matriz-pixel.png',
                  mimeType: 'image/png',
                  buffer: fs.readFileSync(path.join(__dirname, '../sentinelas/fixtures/pixel.png')),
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
      return { turno, modelo: agente.id, limpeza };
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
  classificar,
  textoSeguro,
  criarTeto,
  estimar,
  planejarCasos,
  relatorioMarkdown,
  executarMatriz,
  executorDoTenant,
};

/** Inspect the rendered native model parameters, not the unrelated ephemeral web tool badge. */
async function descobrirControles(page, urlAlvo, spec) {
  await page.goto(`${urlAlvo}/c/new?${new URLSearchParams({ spec: spec.name })}`, {
    waitUntil: 'domcontentloaded',
    timeout: 45000,
  });
  await page.waitForSelector('#prompt-textarea', { timeout: 45000 });
  await page.waitForFunction(() => !new URLSearchParams(window.location.search).has('spec'), null, {
    timeout: 10000,
  });
  const painel = page.locator('[data-testid="nav-panel-parameters"]');
  const visao = spec.preset?.imageDetail != null;
  if (!(await painel.count())) return { visao };
  if ((await painel.getAttribute('aria-pressed')) !== 'true')
    await painel.click({ timeout: 10000 });
  const switchWeb = page.locator('#web_search-dynamic-switch');
  const web = (await switchWeb.isVisible()) && (await switchWeb.isEnabled());
  const esforcos = [];
  let campoEsforco;
  for (const campo of ['reasoning_effort', 'effort', 'thinkingLevel']) {
    if (await page.locator(`#${campo}-dynamic-setting-slider [role="slider"]`).isVisible()) {
      campoEsforco = campo;
      break;
    }
  }
  if (campoEsforco) {
    const slider = page.locator(`#${campoEsforco}-dynamic-setting-slider [role="slider"]`);
    await slider.press('Home');
    const nomes = {
      minimal: 'minimal',
      mínimo: 'minimal',
      low: 'low',
      baixo: 'low',
      medium: 'medium',
      médio: 'medium',
      high: 'high',
      alto: 'high',
      xhigh: 'xhigh',
      'extra alto': 'xhigh',
      max: 'max',
      máximo: 'max',
    };
    for (let i = 0; i < 8; i++) {
      const valor = await page.locator(`#${campoEsforco}-dynamic-setting-input`).inputValue();
      const esforco = nomes[valor.toLowerCase()];
      if (esforco && !esforcos.includes(esforco)) esforcos.push(esforco);
      await slider.press('ArrowRight');
    }
  }
  return { web, esforco: esforcos[0], esforcos, campoEsforco, visao };
}
module.exports.descobrirControles = descobrirControles;
