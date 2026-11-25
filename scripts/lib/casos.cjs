/* Documentary matrix, 2026-11-25: D01–D20 = section 3, E01–E33 = section 5.
 * Select only specs actually returned by the tenant. Never send a catalog alias as a model.
 * Requesty names checked against labschat-ansible roles/labschat/defaults/main.yml.
 */
const OPENAI = [
  'gpt-5',
  'gpt-5-mini',
  'gpt-5.4',
  'gpt-5.4-mini',
  'gpt-5.4-nano',
  'gpt-5.6-luna',
  'gpt-6-1-terra',
];
const DEEPSEEK = ['deepseek-flash', 'deepseek-v4-flash'];
const GROK = ['grok-4.3', 'grok-4-20'];
const MARITACA = ['sabiazinho-4', 'sabia-4', 'sabia-4-thinking'];
const REQUESTY = [
  'mistral-large-4',
  'gpt-6-1-sol',
  'gpt-6-luna',
  'gemini-4-argon',
  'gemini-3-8-flash',
  'kimi-k3-1-pro',
  'deepseek-v4-pro',
  'deepseek-v4-1-flash',
  'glm-5-3',
  'qwen3-8',
].map((n) => `extras-requesty-${n}`);
const ROUTER = [
  'auto',
  'deepseek-v4-flash',
  'mistral-large-4',
  'glm-5-2',
  'glm-5-3',
  'glm-5-3-flash',
  'kimi-k3-1-pro',
  'kimi-k2-7-code',
  'kimi-k2-6',
  'minimax-m3',
  'qwen3-7-plus',
  'qwen3-7-max',
  'qwen4-max',
].map((n) => `or-${n}`);
const GEMINI = [
  '3-7-flash',
  '3-8-flash',
  '4-carbon',
  '4-hydrogen',
  '4-neon',
  '3-6-flash',
  '3-5-flash-lite',
  '3-flash-preview',
  '3-1-flash-lite',
].map((n) => `gemini-${n}`);
const GPT_REQUESTY = ['extras-requesty-gpt-6-1-sol', 'extras-requesty-gpt-6-luna'];
const TEXT_ONLY = [
  'or-deepseek-v4-flash',
  'or-glm-5-2',
  'or-glm-5-3',
  'or-qwen3-7-max',
  'extras-requesty-deepseek-v4-pro',
  'extras-requesty-glm-5-3',
  'extras-requesty-qwen3-8',
];
const variacoes = (key, values, extra = {}) =>
  values.map((value) => ({ parametros: { ...extra, [key]: value } }));
const ferramenta = { ferramenta: 'calculator' };
const INVALIDAS = [
  {
    id: 'D01',
    specs: ['gpt-5.6-luna', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.4-nano'],
    variantes: [
      { ...ferramenta, parametros: { useResponsesApi: false, reasoning_effort: 'medium' } },
    ],
  },
  { id: 'D02', specs: DEEPSEEK, variantes: [{ parametros: { web_search: true } }] },
  {
    id: 'D03',
    specs: GPT_REQUESTY,
    variantes: variacoes('useResponsesApi', [false, true]).map((v) => ({ ...v, ...ferramenta })),
  },
  {
    id: 'D04',
    specs: ['gpt-6-1-terra'],
    variantes: variacoes('reasoning_effort', ['medium', 'none'], { useResponsesApi: false }).map(
      (v) => ({ ...v, ...ferramenta }),
    ),
  },
  {
    id: 'D05',
    specs: ['or-glm-5-3', 'or-glm-5-3-flash', 'or-kimi-k2-7-code'],
    variantes: [{ parametros: { reasoning_effort: 'none' } }],
  },
  { id: 'D06', specs: TEXT_ONLY, variantes: [{ tipo: 'visao', parametros: {} }] },
  {
    id: 'D07',
    specs: GROK,
    variantes: [
      { parametros: { stop: ['fim'] } },
      { parametros: { frequency_penalty: 0.1 } },
      { parametros: { presence_penalty: 0.1 } },
    ],
  },
  {
    id: 'D08',
    specs: ['claude-haiku-4-5'],
    variantes: [
      { saida: 2048, parametros: { thinking: true, thinkingBudget: 1024, temperature: 0.5 } },
    ],
  },
  {
    id: 'D09',
    specs: ['gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-neon'],
    variantes: [{ parametros: { thinkingLevel: 'minimal' } }],
  },
  {
    id: 'D10',
    specs: OPENAI,
    variantes: [
      ...variacoes('reasoning_effort', ['none', 'xhigh', 'max']).map((v) => ({
        ...v,
        specs: ['gpt-5', 'gpt-5-mini'],
      })),
      ...variacoes('reasoning_effort', ['minimal', 'max']).map((v) => ({
        ...v,
        specs: ['gpt-5.4', 'gpt-5.4-mini', 'gpt-5.4-nano'],
      })),
      { specs: ['gpt-5.6-luna'], parametros: { reasoning_effort: 'minimal' } },
      {
        specs: ['gpt-5', 'gpt-5-mini'],
        parametros: { reasoning_effort: 'minimal', web_search: true },
      },
    ],
  },
  {
    id: 'D11',
    specs: ['gpt-5.4', 'gpt-5.4-mini'],
    variantes: [
      { parametros: { reasoning_effort: 'medium', temperature: 0.5 } },
      { parametros: { reasoning_effort: 'medium', top_p: 0.9 } },
    ],
  },
  {
    id: 'D12',
    specs: ['gemini-2-5-flash', 'gemini-2-5-pro'],
    variantes: [{ ...ferramenta, parametros: { url_context: true } }],
  },
  {
    id: 'D13',
    specs: ['extras-requesty-gemini-4-argon', 'extras-requesty-gemini-3-8-flash'],
    variantes: variacoes('reasoning_effort', ['low', 'medium', 'high', 'max']),
  },
  { id: 'D14', specs: GEMINI, variantes: [{ ...ferramenta, parametros: { web_search: true } }] },
  {
    id: 'D15',
    specs: ['gemini-4-hydrogen', 'gemini-4-neon'],
    variantes: [{ parametros: { temperature: 3 } }, { parametros: { topP: 1.5 } }],
  },
  {
    id: 'D16',
    specs: GROK,
    variantes: [
      ...variacoes('reasoning_effort', [
        'none',
        'minimal',
        'low',
        'medium',
        'high',
        'xhigh',
        'max',
      ]).map((v) => ({ ...v, specs: ['grok-4-20'] })),
      ...variacoes('reasoning_effort', ['minimal', 'max']).map((v) => ({
        ...v,
        specs: ['grok-4.3'],
      })),
    ],
  },
  {
    id: 'D17',
    specs: [...ROUTER, ...REQUESTY, ...MARITACA, ...DEEPSEEK],
    variantes: [
      { parametros: { useResponsesApi: true } },
      { ...ferramenta, parametros: { useResponsesApi: true } },
    ],
  },
  {
    id: 'D18',
    specs: ['gpt-5', 'gpt-5.4', 'gpt-5.6-luna', 'gpt-6-1-terra'],
    variantes: [
      { parametros: { useResponsesApi: true, reasoning_mode: 'pro' } },
      { parametros: { useResponsesApi: true, reasoning_context: 'current_turn' } },
    ],
  },
  {
    id: 'D19',
    specs: [...DEEPSEEK, ...GROK, ...MARITACA, ...REQUESTY],
    variantes: [{ parametros: { verbosity: 'low' } }],
  },
  {
    id: 'D20',
    specs: ['gpt-5.6-luna'],
    variantes: [
      { ...ferramenta, parametros: { useResponsesApi: false }, omitir: ['reasoning_effort'] },
    ],
  },
];

// Section 5 explicitly allows a coverage gap with a reason. Never equate acceptance
// of a request with proof of summary content, native PDF delivery or range discovery.
const EMPIRICAS = [
  ['D20'],
  ['D01'],
  ['D04'],
  'Resumo de raciocínio não tem asserção de conteúdo nesta rodada.',
  'PDF nativo requer fixture e confirmação de entrega distintas do contexto textual.',
  'Amostragem em Terra/5.4-nano não está entre as variantes desta rodada.',
  'Verbosidade de OpenAI direto não está entre as variantes desta rodada.',
  ['D18'],
  'D03 cobre os dois modos com tools; temperature/top_p dos GPT Requesty não estão cobertos.',
  ['D14'],
  'PDF nativo de Vertex não está coberto pela fixture de contexto.',
  'D15 mede dois valores fora da faixa; não determina toda a faixa aceita.',
  ['D13'],
  ['D16'],
  'D19 cobre verbosity; resumo e PDF do Grok não estão cobertos.',
  'Grok com raciocínio explícito em CC + tools não está entre as variantes desta rodada.',
  ['D19'],
  'O fork não expõe deepseek_web_search nesta ferramenta; não fazemos chamada direta ao provedor.',
  'A entrega do DeepSeek é forçada a OCR; este teste não contorna a política do tenant.',
  ['F02'],
  ['D17'],
  'Esforços individuais do sabia-4-thinking não estão entre as variantes documentais.',
  'Maritaca com busca e function simultâneas não está entre as variantes desta rodada.',
  ['D19'],
  ['D17'],
  ['D06'],
  'medium no or-glm-5-3 não está entre as variantes desta rodada.',
  'Effort em Kimi/Minimax/Qwen sem reasoning_effort não tem variante explícita.',
  'or-auto é chamado se presente, mas não confirmamos a identidade do destino escolhido.',
  ['D06'],
  'PDF input_file em tensorx/mistral não está coberto pela fixture de contexto.',
  'Amostragem em tensorx não está entre as variantes desta rodada.',
  'mistral-direct recebe os seis casos básicos; a linha inteira não tem contrato documental.',
];

function documentais(spec) {
  const casos = [];
  for (const regra of INVALIDAS) {
    if (!regra.specs.includes(spec.name)) continue;
    regra.variantes.forEach((v, index) => {
      if (v.specs && !v.specs.includes(spec.name)) return;
      let pergunta = 'Responda apenas OK.';
      if (v.tipo === 'visao') pergunta = 'Qual a cor do pixel da imagem? Responda uma palavra.';
      if (v.ferramenta) pergunta = 'Use calculator para calcular 17*19. Responda só o resultado.';
      casos.push({
        id: `${regra.id}-${index + 1}`,
        origem: regra.id,
        suportado: true,
        tipo: v.tipo,
        saida: v.saida ?? 1024,
        parametros: v.parametros,
        ferramenta: v.ferramenta,
        omitir: v.omitir ?? [],
        pergunta,
      });
    });
  }
  return casos;
}

function cobertura(celulas) {
  const filtros = {
    1: ['gpt-5.6-luna'],
    2: ['gpt-5.4', 'gpt-5.4-mini'],
    3: ['gpt-6-1-terra'],
    10: ['gemini-3-5-flash-lite', 'gemini-3-8-flash', 'gemini-4-carbon'],
    13: ['extras-requesty-gemini-4-argon', 'extras-requesty-gemini-3-8-flash'],
    14: GROK,
    17: DEEPSEEK,
    20: ['sabiazinho-4'],
    21: ['sabiazinho-4', 'sabia-4-thinking'],
    24: MARITACA,
    25: ROUTER,
    26: ['or-glm-5-3'],
    30: ['extras-requesty-deepseek-v4-pro', 'extras-requesty-glm-5-3', 'extras-requesty-qwen3-8'],
  };
  const resumir = (id, fontes, specs) => {
    const cells = celulas.filter(
      (c) => fontes.includes(c.origem) && (!specs || specs.includes(c.spec)),
    );
    const esperados = INVALIDAS.filter((r) => fontes.includes(r.id)).flatMap((r) =>
      r.specs
        .filter((name) => !specs || specs.includes(name))
        .flatMap((name) =>
          documentais({ name })
            .filter((c) => c.origem === r.id)
            .map((c) => `${name}/${c.id}`),
        ),
    );
    const ausentes = esperados.filter((key) => !cells.some((c) => `${c.spec}/${c.caso}` === key));
    const completa =
      ausentes.length === 0 &&
      cells.length > 0 &&
      cells.every((c) => ['ok', 'recusado_provedor', 'recusado_local'].includes(c.veredito));
    let motivo = 'Nenhuma spec correspondente disponível/verificada no alvo.';
    if (cells.length)
      motivo = 'Há células não verificadas; ver teto, preço, tempo ou falha em cada célula.';
    if (ausentes.length)
      motivo = `${ausentes.length} combinações não disponíveis no catálogo do alvo.`;
    if (completa) motivo = 'Vereditos observados no alvo.';
    return {
      id,
      ausentes,
      estado: completa ? 'coberta' : 'nao_coberta',
      motivo,
      casos: cells.map((c) => `${c.spec}/${c.caso}`),
    };
  };
  return {
    invalidas: INVALIDAS.map((r) => resumir(r.id, [r.id])),
    empiricas: EMPIRICAS.map((e, index) =>
      Array.isArray(e)
        ? resumir(`E${String(index + 1).padStart(2, '0')}`, e, filtros[index + 1])
        : { id: `E${String(index + 1).padStart(2, '0')}`, estado: 'nao_coberta', motivo: e },
    ),
  };
}

module.exports = { documentais, cobertura, INVALIDAS };
