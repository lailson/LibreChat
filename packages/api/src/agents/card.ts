import { Tools } from 'librechat-data-provider';

/**
 * Tools the chat input keys on to offer an upload target (file search, code). The VIEW card
 * of `GET /api/agents/:id` names only these: MCP, action and other tool IDs describe how the
 * agent is configured, which only `GET /api/agents/:id/expanded` (EDIT) serves.
 */
const AGENT_CARD_TOOLS: ReadonlySet<string> = new Set([Tools.file_search, Tools.execute_code]);

/** The agent's tools a VIEW-only reader may see, in stored order. */
export function projectAgentCardTools(tools: unknown): string[] {
  if (!Array.isArray(tools)) {
    return [];
  }
  return tools.filter(
    (tool): tool is string => typeof tool === 'string' && AGENT_CARD_TOOLS.has(tool),
  );
}
