import {
  modelAllowsSampling,
  getModelParameterCapabilities,
  normalizeModelReasoningEffort,
} from 'librechat-data-provider';
import type {
  AgentPlan,
  ModelRef,
  ModelCatalog,
  AgentSnapshot,
  RetargetEntry,
  AgentModelUpdate,
} from './types';
import { observe } from './fingerprint';

/** Reason codes are stable identifiers; the operator guide documents each one. */
export const RetargetReason = {
  notFound: 'not_found',
  alreadyTarget: 'already_target',
  sourceMismatch: 'source_mismatch',
  targetNotInCatalog: 'target_not_in_catalog',
  legacyOcrResource: 'legacy_ocr_resource',
  parameterModelMismatch: 'parameter_model_mismatch',
  effortAdjusted: 'effort_adjusted_by_target',
  samplingUnsupported: 'sampling_unsupported_by_target',
  providerChangeWithParameters: 'provider_change_with_parameters',
} as const;

export const RetargetWarning = {
  capabilitiesUnknown: 'target_capabilities_unknown',
  samplingUnknown: 'sampling_support_unknown',
  providerChanges: 'provider_changes',
  hasGraph: 'has_subagents_or_edges',
  hasMcp: 'has_mcp_tools',
  hasActions: 'has_actions',
} as const;

export function catalogServes(catalog: ModelCatalog, target: ModelRef): boolean {
  const models = catalog[target.provider];
  return Array.isArray(models) && models.includes(target.model);
}

function isOnTarget(agent: AgentSnapshot, target: ModelRef): boolean {
  const parameterModel = agent.model_parameters?.model;
  return (
    agent.provider === target.provider &&
    agent.model === target.model &&
    (parameterModel == null || parameterModel === target.model)
  );
}

function reasoningEffort(parameters: Record<string, unknown>): string | undefined {
  if (typeof parameters.reasoning_effort === 'string') return parameters.reasoning_effort;
  const nested = (parameters.reasoning as { effort?: unknown } | undefined)?.effort;
  return typeof nested === 'string' ? nested : undefined;
}

function parameterReasons(
  parameters: Record<string, unknown>,
  target: ModelRef,
  warnings: string[],
): string[] {
  const reasons: string[] = [];
  const effort = reasoningEffort(parameters);
  const hasSampling =
    parameters.temperature != null || parameters.top_p != null || parameters.topP != null;
  if (effort == null && !hasSampling) {
    return reasons;
  }

  const capabilities = getModelParameterCapabilities(target.model);
  if (!capabilities) {
    warnings.push(RetargetWarning.capabilitiesUnknown);
    return reasons;
  }
  /** The runtime silently rewrites these for the target; that is a behavior change the
   *  approved list did not describe, so it needs an explicit decision per agent. */
  if (effort != null && normalizeModelReasoningEffort(capabilities, effort) !== effort) {
    reasons.push(RetargetReason.effortAdjusted);
  }
  const samplingChecks: Array<[unknown, typeof capabilities.temperature]> = [
    [parameters.temperature, capabilities.temperature],
    [parameters.top_p ?? parameters.topP, capabilities.topP],
  ];
  for (const [value, support] of samplingChecks) {
    if (value == null) continue;
    if (!modelAllowsSampling(support, effort)) {
      reasons.push(RetargetReason.samplingUnsupported);
    } else if (support === 'unknown') {
      warnings.push(RetargetWarning.samplingUnknown);
    }
  }
  return [...new Set(reasons)];
}

function graphWarnings(agent: AgentSnapshot, warnings: string[]): void {
  const facets = observe(agent).facets;
  if (facets.graph.count > 0) warnings.push(RetargetWarning.hasGraph);
  if (facets.mcp.count > 0 || (agent.mcpServerNames?.length ?? 0) > 0) {
    warnings.push(RetargetWarning.hasMcp);
  }
  if ((agent.actions?.length ?? 0) > 0) warnings.push(RetargetWarning.hasActions);
}

function buildUpdate(
  agent: AgentSnapshot,
  entry: RetargetEntry,
  target: ModelRef,
): AgentModelUpdate {
  const update: AgentModelUpdate = { provider: target.provider, model: target.model };
  /** The runtime and traces read `model_parameters.model` before `model`; leaving the old
   *  name there would keep reporting (and, on some paths, routing) the old model. */
  if (agent.model_parameters?.model === entry.from.model) {
    update.model_parameters = { ...agent.model_parameters, model: target.model };
  }
  return update;
}

/**
 * Decides, from one read of the agent and the served catalog, whether the agent may move.
 * Pure: no I/O. Anything not positively known to be safe blocks the agent.
 */
export function planAgent(
  entry: RetargetEntry,
  agent: AgentSnapshot | null,
  target: ModelRef,
  catalog: ModelCatalog,
): AgentPlan {
  const warnings: string[] = [];
  if (agent == null) {
    return {
      id: entry.id,
      action: 'block',
      reasons: [RetargetReason.notFound],
      warnings,
      before: null,
      update: null,
    };
  }
  const before = observe(agent);
  if (isOnTarget(agent, target)) {
    return {
      id: entry.id,
      action: 'skip',
      reasons: [RetargetReason.alreadyTarget],
      warnings,
      before,
      update: null,
    };
  }

  const reasons: string[] = [];
  if (agent.provider !== entry.from.provider || agent.model !== entry.from.model) {
    reasons.push(RetargetReason.sourceMismatch);
  }
  if (!catalogServes(catalog, target)) {
    reasons.push(RetargetReason.targetNotInCatalog);
  }
  /** The update handler converts a legacy `ocr` resource on any write, which would change
   *  the agent's files as a side effect of a model change. */
  if (
    agent.tool_resources != null &&
    'ocr' in agent.tool_resources &&
    agent.tool_resources.ocr != null
  ) {
    reasons.push(RetargetReason.legacyOcrResource);
  }
  const parameterModel = agent.model_parameters?.model;
  if (parameterModel != null && parameterModel !== entry.from.model) {
    reasons.push(RetargetReason.parameterModelMismatch);
  }

  const { model: _model, ...parameters } = agent.model_parameters ?? {};
  if (entry.from.provider !== target.provider) {
    warnings.push(RetargetWarning.providerChanges);
    if (Object.keys(parameters).length > 0) {
      reasons.push(RetargetReason.providerChangeWithParameters);
    }
  }
  reasons.push(...parameterReasons(parameters, target, warnings));
  graphWarnings(agent, warnings);

  if (reasons.length > 0) {
    return { id: entry.id, action: 'block', reasons, warnings, before, update: null };
  }
  return {
    id: entry.id,
    action: 'migrate',
    reasons,
    warnings,
    before,
    update: buildUpdate(agent, entry, target),
  };
}
