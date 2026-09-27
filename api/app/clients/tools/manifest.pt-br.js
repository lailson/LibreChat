/**
 * Traduções pt-BR para o DIÁLOGO de ferramentas (nome e descrição que o
 * usuário vê no construtor de agentes). Aplicadas sobre o manifest upstream
 * por `pluginKey` em manifest.js — arquivo separado de propósito: o upstream
 * atualiza o manifest.json a cada merge e este mapa não conflita.
 *
 * Só toca no METADADO de UI. A descrição que o MODELO recebe vive nas
 * definições de cada tool e não é traduzida aqui — traduzi-la mudaria o
 * comportamento do agente, não a aparência.
 */
module.exports = {
  traversaal_search: {
    name: 'Busca na Web (Traversaal)',
    description: 'Pesquisa informações atualizadas na internet para responder às suas perguntas.',
  },
  google: {
    name: 'Busca Google',
    description:
      'Pesquisa no Google informações como notícias, clima e esportes para responder melhor às suas perguntas.',
  },
  image_gen_oai: {
    name: 'Imagens (OpenAI)',
    description:
      'Cria e edita imagens a partir de uma descrição em texto, usando os modelos da OpenAI.',
  },
  wolfram: {
    name: 'Wolfram',
    description: 'Resolve cálculos matemáticos, consultas científicas e dados em tempo real.',
  },
  dalle: {
    name: 'DALL-E 3',
    description: 'Cria imagens realistas e arte a partir de uma descrição em texto.',
  },
  tavily_search_results_json: {
    name: 'Busca Tavily',
    description:
      'Pesquisa na internet e devolve os resultados mais relevantes para a sua pergunta.',
  },
  calculator: {
    name: 'Calculadora',
    description: 'Faz cálculos simples e complexos com precisão.',
  },
  ask_user_question: {
    name: 'Perguntar ao Usuário',
    description:
      'Permite que o agente pause no meio da tarefa para fazer uma pergunta e esclarecer o que você pediu antes de continuar.',
  },
  'stable-diffusion': {
    name: 'Stable Diffusion',
    description: 'Gera imagens fotorrealistas a partir de um texto.',
  },
  'azure-ai-search': {
    name: 'Busca Azure AI',
    description:
      'Busca informações nos documentos da sua organização indexados no Azure AI Search.',
  },
  open_weather: {
    name: 'Previsão do Tempo',
    description: 'Mostra a previsão do tempo atual e dados históricos de qualquer cidade.',
  },
  flux: {
    name: 'Flux',
    description: 'Gera imagens a partir de um texto usando a API do Flux.',
  },
  gemini_image_gen: {
    name: 'Imagens (Gemini)',
    description: 'Gera imagens de alta qualidade com os modelos de imagem do Google Gemini.',
  },
};
