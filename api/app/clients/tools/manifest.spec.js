const { manifestToolMap, isAgentsOnlyTool, availableTools } = require('./manifest');
const manifestOriginal = require('./manifest.json');
const overridesPtBr = require('./manifest.pt-br');

describe('isAgentsOnlyTool', () => {
  it('flags ask_user_question (agentsOnly in the real manifest) in both wire shapes', () => {
    // Guard the data too: the whole assistants-rejection path keys on this flag.
    expect(manifestToolMap['ask_user_question']?.agentsOnly).toBe(true);

    expect(isAgentsOnlyTool('ask_user_question')).toBe(true);
    expect(isAgentsOnlyTool({ type: 'function', function: { name: 'ask_user_question' } })).toBe(
      true,
    );
  });

  it('does not flag ordinary manifest tools, unknown tools, or malformed inputs', () => {
    expect(isAgentsOnlyTool('calculator')).toBe(false);
    expect(isAgentsOnlyTool('nonexistent_tool')).toBe(false);
    expect(isAgentsOnlyTool({ type: 'function', function: { name: 'calculator' } })).toBe(false);
    expect(isAgentsOnlyTool(undefined)).toBe(false);
    expect(isAgentsOnlyTool({})).toBe(false);
    expect(isAgentsOnlyTool({ type: 'code_interpreter' })).toBe(false);
  });
});

describe('traduções pt-BR do diálogo (TASK-014)', () => {
  it('toda tradução aponta para uma ferramenta que existe no manifest', () => {
    const chaves = new Set(manifestOriginal.map((t) => t.pluginKey));
    for (const chave of Object.keys(overridesPtBr)) {
      expect(chaves.has(chave)).toBe(true);
    }
  });

  it('toda tradução traz name e description preenchidos', () => {
    for (const [chave, tradução] of Object.entries(overridesPtBr)) {
      expect(typeof tradução.name).toBe('string');
      expect(tradução.name.length).toBeGreaterThan(0);
      expect(typeof tradução.description).toBe('string');
      expect(tradução.description.length).toBeGreaterThan(10);
    }
  });

  it('a lista servida traz o texto traduzido sem perder metadado do upstream', () => {
    const calculadora = availableTools.find((t) => t.pluginKey === 'calculator');
    expect(calculadora.name).toBe('Calculadora');
    expect(calculadora.description).toBe('Faz cálculos simples e complexos com precisão.');
    // o resto do objeto (icon, isLocal etc.) segue intacto
    const original = manifestOriginal.find((t) => t.pluginKey === 'calculator');
    for (const [campo, valor] of Object.entries(original)) {
      if (campo !== 'name' && campo !== 'description') {
        expect(calculadora[campo]).toEqual(valor);
      }
    }
  });

  it('agentsOnly sobrevive à tradução (guarda do runtime de assistants)', () => {
    const pergunta = availableTools.find((t) => t.pluginKey === 'ask_user_question');
    expect(pergunta.name).toBe('Perguntar ao Usuário');
    expect(pergunta.agentsOnly).toBe(true);
  });
});
