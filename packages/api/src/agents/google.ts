import { Providers } from '@librechat/agents';
import { logger } from '@librechat/data-schemas';
import { ErrorTypes } from 'librechat-data-provider';
import type { AgentInputs, GraphEdge } from '@librechat/agents';

const geminiModelVersionRegex = /^gemini-(\d+)(?:\.(\d+))?(?:-|$)/;
const googleToolCombinationTextModels = [
  'gemini-3-flash-preview',
  'gemini-3-pro-preview',
  'gemini-3.1-flash-lite',
  'gemini-3.1-pro-preview',
];
const googleToolCombinationExcludedModalityRegex =
  /(?:^|-)image(?:-|$)|(?:^|-)live(?:-|$)|(?:^|-)tts(?:-|$)/;

export function hasGoogleSearchTool(tool: unknown): boolean {
  if (tool == null || typeof tool !== 'object') {
    return false;
  }
  return 'googleSearch' in tool || 'googleSearchRetrieval' in tool;
}

function normalizeGoogleModelName(model: string): string {
  const normalized = model.trim().toLowerCase();
  return normalized.split('/').pop() ?? normalized;
}

function isKnownGoogleToolCombinationTextModel(model: string): boolean {
  return googleToolCombinationTextModels.some(
    (knownModel) => model === knownModel || model.startsWith(`${knownModel}-`),
  );
}

function isGemini35OrLater(model: string): boolean {
  const match = geminiModelVersionRegex.exec(model);
  if (!match) {
    return false;
  }
  const major = Number(match[1]);
  const minor = Number(match[2] ?? '0');
  return major > 3 || (major === 3 && minor >= 5);
}

function supportsGoogleToolCombination(model: unknown): boolean {
  if (typeof model !== 'string') {
    return false;
  }
  const normalized = normalizeGoogleModelName(model);
  if (googleToolCombinationExcludedModalityRegex.test(normalized)) {
    return false;
  }
  return isKnownGoogleToolCombinationTextModel(normalized) || isGemini35OrLater(normalized);
}

function isGoogleToolCombinationProvider(provider?: string): boolean {
  return provider === Providers.GOOGLE || provider === Providers.VERTEXAI;
}

function dropUnsupportedGoogleSearch({
  provider,
  model,
  tools,
  agentId,
}: {
  provider?: string;
  model: unknown;
  tools?: unknown[];
  agentId?: string;
}): unknown[] | undefined {
  if (
    !tools?.length ||
    !isGoogleToolCombinationProvider(provider) ||
    supportsGoogleToolCombination(model)
  ) {
    return tools;
  }
  const resolvedTools = tools.filter((tool) => !hasGoogleSearchTool(tool));
  const removed = tools.length - resolvedTools.length;
  // Another native tool (urlContext) still fails the assert: dropping the
  // search would only log a resolution that did not happen.
  if (removed === 0 || resolvedTools.length > 0) {
    return tools;
  }
  const message = `[createRun][Agent: ${agentId ?? 'ephemeral'}] Removed ${removed} ${provider} native web search tool(s); model ${String(model)} cannot combine it with agent tools.`;
  // An id the version check cannot read (an alias, a tuned model) is refused
  // fail-closed: say so above debug, or a model that could combine the tools
  // loses its search with nothing visible.
  if (typeof model !== 'string' || !geminiModelVersionRegex.test(normalizeGoogleModelName(model))) {
    logger.warn(`${message} The model id is not a recognised Gemini version.`);
  } else {
    logger.debug(message);
  }
  return resolvedTools;
}

/** Finalize after run filtering and SDK-generated tool descriptors are known. */
export function finalizeGoogleTools(agent: AgentInputs, edges: readonly GraphEdge[] = []): void {
  if (isGoogleToolCombinationProvider(agent.provider)) {
    const hasAgentTools =
      (agent.toolDefinitions?.length ?? 0) > 0 ||
      (agent.graphTools?.length ?? 0) > 0 ||
      (agent.subagentConfigs?.length ?? 0) > 0 ||
      agent.tools?.some((tool) => typeof tool.name === 'string') === true ||
      edges.some(
        (edge) =>
          edge.edgeType !== 'direct' &&
          !(
            edge.edgeType == null &&
            edge.condition == null &&
            (!Array.isArray(edge.from) || edge.from.length === 1) &&
            Array.isArray(edge.to) &&
            edge.to.length > 1
          ) &&
          (Array.isArray(edge.from)
            ? edge.from.includes(agent.agentId)
            : edge.from === agent.agentId),
      );
    if (hasAgentTools && agent.tools?.length) {
      const providerTools = agent.tools.filter((tool) => typeof tool.name !== 'string');
      const remaining = dropUnsupportedGoogleSearch({
        provider: agent.provider,
        model: agent.clientOptions?.model,
        tools: providerTools,
        agentId: agent.agentId,
      });
      if (remaining !== providerTools) {
        agent.tools = agent.tools.filter((tool) => !hasGoogleSearchTool(tool));
      }
      if ((remaining?.length ?? 0) > 0) {
        if (!supportsGoogleToolCombination(agent.clientOptions?.model)) {
          throw new Error(`{ "type": "${ErrorTypes.GOOGLE_TOOL_CONFLICT}"}`);
        }
        agent.clientOptions = { ...agent.clientOptions, includeServerSideToolInvocations: true };
      }
    }
  }
  for (const config of agent.subagentConfigs ?? []) {
    if ('agents' in config && config.agents != null) {
      for (const member of config.agents) {
        finalizeGoogleTools(member, config.edges);
      }
    } else if (config.agentInputs != null) {
      finalizeGoogleTools(config.agentInputs);
    }
  }
}
