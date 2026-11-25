import { logger } from '@librechat/data-schemas';
import { modelRequiresResponsesApi } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';

/** Apply before shaping provider options and again when runtime tools are known.
 * Undefined effort uses the model's default reasoning; only explicit none opts out.
 * Mutates only the request-local options, never the saved agent. */
export function enforceAgentResponsesApi({
  model,
  endpoint,
  provider,
  hasTools,
  parameters,
  appConfig,
}: {
  model?: string | null;
  endpoint: string;
  provider: string;
  hasTools: boolean;
  parameters: {
    useResponsesApi?: boolean;
    reasoning_effort?: unknown;
    reasoningEffort?: unknown;
    reasoning?: unknown;
    modelKwargs?: Record<string, unknown>;
  };
  appConfig?: Pick<AppConfig, 'modelSpecs'>;
}): boolean {
  if (provider !== 'openAI' || !hasTools || parameters.useResponsesApi === true) return false;
  const reasoning = parameters.reasoning ?? parameters.modelKwargs?.reasoning;
  const effort =
    parameters.reasoning_effort ??
    parameters.reasoningEffort ??
    parameters.modelKwargs?.reasoning_effort ??
    (reasoning != null && typeof reasoning === 'object' && 'effort' in reasoning
      ? reasoning.effort
      : undefined);
  if (
    effort === 'none' ||
    !modelRequiresResponsesApi(model, endpoint, appConfig?.modelSpecs?.list)
  ) {
    return false;
  }
  parameters.useResponsesApi = true;
  const kwargs = parameters.modelKwargs;
  if (kwargs && (kwargs.max_completion_tokens != null || kwargs.max_tokens != null)) {
    parameters.modelKwargs = {
      ...kwargs,
      max_output_tokens:
        kwargs.max_output_tokens ?? kwargs.max_completion_tokens ?? kwargs.max_tokens,
    };
    delete parameters.modelKwargs.max_completion_tokens;
    delete parameters.modelKwargs.max_tokens;
  }
  logger.debug('[agents] Forced Responses API for catalog model with tools and reasoning');
  return true;
}
