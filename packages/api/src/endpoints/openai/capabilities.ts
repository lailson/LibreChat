import { logger } from '@librechat/data-schemas';
import {
  getModelParameterCapabilities,
  modelAllowsSampling,
  normalizeModelReasoningEffort,
} from 'librechat-data-provider';

/** Operates on request copies only. Diagnostics contain parameter names, never
 * model names or submitted values, which may originate in user input. */
export function normalizeOpenAIParameters(
  model: string | null | undefined,
  config: Record<string, unknown>,
  kwargs: Record<string, unknown>,
): void {
  const capabilities = getModelParameterCapabilities(model);
  if (!capabilities) return;

  let effort: string | undefined;
  const adjusted = new Set<string>();
  for (const target of [kwargs, config]) {
    if (typeof target.reasoning_effort === 'string') {
      const normalized = normalizeModelReasoningEffort(capabilities, target.reasoning_effort);
      if (normalized !== target.reasoning_effort) {
        adjusted.add('reasoning_effort');
        if (normalized == null) delete target.reasoning_effort;
        else target.reasoning_effort = normalized;
      }
      effort = normalized;
    }
    const reasoning = target.reasoning;
    if (
      reasoning &&
      typeof reasoning === 'object' &&
      'effort' in reasoning &&
      typeof reasoning.effort === 'string'
    ) {
      const normalized = normalizeModelReasoningEffort(capabilities, reasoning.effort);
      if (normalized !== reasoning.effort) {
        adjusted.add('reasoning_effort');
        target.reasoning = { ...reasoning, effort: normalized };
      }
      effort = normalized;
    }
  }
  for (const target of [config, kwargs]) {
    for (const param of ['temperature', 'topP', 'top_p'] as const) {
      const support = param === 'temperature' ? capabilities.temperature : capabilities.topP;
      if (target[param] != null && !modelAllowsSampling(support, effort)) {
        delete target[param];
        adjusted.add(param);
      }
    }
  }
  if (adjusted.size > 0) {
    logger.info('[OpenAI] Normalized unsupported model parameters', { parameters: [...adjusted] });
  }
}
