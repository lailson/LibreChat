const availableTools = require('./manifest.json');
const manifestPtBr = require('./manifest.pt-br');

/** Traduções pt-BR do diálogo (TASK-014): sobrescrevem nome/descrição por
 * `pluginKey`; chave sem tradução segue com o texto do upstream. */
const availableToolsTraduzido = availableTools.map((tool) =>
  manifestPtBr[tool.pluginKey] ? { ...tool, ...manifestPtBr[tool.pluginKey] } : tool,
);

/** @type {Record<string, TPlugin | undefined>} */
const manifestToolMap = {};

/** @type {Array<TPlugin>} */
const toolkits = [];

availableToolsTraduzido.forEach((tool) => {
  manifestToolMap[tool.pluginKey] = tool;
  if (tool.toolkit === true) {
    toolkits.push(tool);
  }
});

/**
 * Whether a tool (string pluginKey, or an OpenAI function-tool object) is
 * flagged `agentsOnly` in the manifest — usable only on the agents runtime
 * (e.g. `ask_user_question`, which pauses a LangGraph run via `interrupt()`).
 * The legacy assistants runtime executes tools with no run to pause and no
 * resume surface, so these must be rejected before assistant create/update —
 * the tools-dialog scoping alone doesn't stop a REST client or a stale saved
 * payload from posting the tool string directly.
 *
 * @param {string | { function?: { name?: string } } | undefined} tool
 * @returns {boolean}
 */
function isAgentsOnlyTool(tool) {
  const name = typeof tool === 'string' ? tool : tool?.function?.name;
  if (!name) {
    return false;
  }
  return manifestToolMap[name]?.agentsOnly === true;
}

module.exports = {
  toolkits,
  availableTools: availableToolsTraduzido,
  manifestToolMap,
  isAgentsOnlyTool,
};
