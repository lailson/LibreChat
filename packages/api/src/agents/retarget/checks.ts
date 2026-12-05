import {
  modelAllowsSampling,
  getModelParameterCapabilities,
  normalizeModelReasoningEffort,
} from 'librechat-data-provider';
import type { AgentPlan, ModelRef, ModelCatalog, AgentSnapshot, RetargetEntry } from './types';
import { observe } from './fingerprint';

/** Reason codes are stable identifiers; the operator guide documents each one. */
export const RetargetReason = {
  notFound: 'not_found',
  alreadyTarget: 'already_target',
  sourceMismatch: 'source_mismatch',
  targetNotInCatalog: 'target_not_in_catalog',
  legacyOcrResource: 'legacy_ocr_resource',
  parameterModelStored: 'parameter_model_stored',
  effortAdjusted: 'effort_adjusted_by_target',
  samplingUnsupported: 'sampling_unsupported_by_target',
  providerChangeWithParameters: 'provider_change_with_parameters',
  capabilitiesUnknown: 'target_capabilities_unknown',
} as const;

export const RetargetWarning = {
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
  /** Without capability evidence the runtime keeps the parameters as they are, untested
   *  against the target: that is a decision for a human, not a default. */
  if (!capabilities) {
    return [RetargetReason.capabilitiesUnknown];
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

function graphWarnings(agent: AgentSnapshot, warnings: string[], key: Buffer): void {
  const facets = observe(agent, key).facets;
  if (facets.graph.count > 0) warnings.push(RetargetWarning.hasGraph);
  if (facets.mcp.count > 0 || (agent.mcpServerNames?.length ?? 0) > 0) {
    warnings.push(RetargetWarning.hasMcp);
  }
  if ((agent.actions?.length ?? 0) > 0) warnings.push(RetargetWarning.hasActions);
}

/**
 * Decides, from one read of the agent and the served catalog, whether the agent may move.
 * Pure: no I/O. A missing capability entry for the target blocks; a capability recorded as
 * 'unknown' for one sampling parameter is only a warning, for the human review of the plan.
 */
export function planAgent(
  entry: RetargetEntry,
  agent: AgentSnapshot | null,
  target: ModelRef,
  catalog: ModelCatalog,
  key: Buffer,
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
  const before = observe(agent, key);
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
  /** Changing it means sending `model_parameters` whole, which can overwrite an editor's
   *  concurrent parameter change (the API has no compare-and-swap). Edit it in the UI first. */
  if (parameterModel != null) {
    reasons.push(RetargetReason.parameterModelStored);
  }

  const { model: _model, ...parameters } = agent.model_parameters ?? {};
  if (entry.from.provider !== target.provider) {
    warnings.push(RetargetWarning.providerChanges);
    if (Object.keys(parameters).length > 0) {
      reasons.push(RetargetReason.providerChangeWithParameters);
    }
  }
  reasons.push(...parameterReasons(parameters, target, warnings));
  graphWarnings(agent, warnings, key);

  if (reasons.length > 0) {
    return { id: entry.id, action: 'block', reasons, warnings, before, update: null };
  }
  return {
    id: entry.id,
    action: 'migrate',
    reasons,
    warnings,
    before,
    update: { provider: target.provider, model: target.model },
  };
}
