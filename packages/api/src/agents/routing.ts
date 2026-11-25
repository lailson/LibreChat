import { logger } from '@librechat/data-schemas';
import { modelRequiresResponsesApi } from 'librechat-data-provider';

/** Decide on request-local options before provider-specific fields are shaped. */
export function enforceAgentResponsesApi({
  model,
  endpoint,
  provider,
  agentId,
  hasTools,
  parameters,
}: {
  model?: string | null;
  endpoint: string;
  provider: string;
  agentId?: string;
  hasTools: boolean;
  parameters: { useResponsesApi?: boolean };
}): boolean {
  if (
    provider !== 'openAI' ||
    !hasTools ||
    parameters.useResponsesApi === true ||
    !modelRequiresResponsesApi(model, endpoint)
  )
    return false;
  parameters.useResponsesApi = true;
  logger.info('[agents] Forced Responses API for tool compatibility', { agentId, model });
  return true;
}
