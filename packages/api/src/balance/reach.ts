import type { ReachableAgent } from '~/agents/traversal';
import { collectReachableAgents } from '~/agents/traversal';

/**
 * An agent a turn can invoke, as the initializers leave it before the run starts: an initialized
 * config, a lazy subagent descriptor (which already carries its model) or graph member metadata.
 */
export interface ModelBoundAgent extends ReachableAgent<ModelBoundAgent> {
  readonly model?: string | null;
  readonly model_parameters?: object | null;
}

/**
 * Every model a turn can invoke: the given roots (the primary agent and its handoff, chain and
 * added-conversation agents) and, recursively, their eager, lazy and graph subagents. The weekly
 * admission checks the bar of each one, because usage settles on the bar of the model that
 * produced it, whichever bar admitted the turn.
 */
export function collectReachableModels(
  roots: readonly (ModelBoundAgent | null | undefined)[],
): string[] {
  const models = new Set<string>();
  for (const agent of collectReachableAgents(roots)) {
    const parameters = agent.model_parameters as { model?: unknown } | null | undefined;
    for (const model of [agent.model, parameters?.model]) {
      if (typeof model === 'string' && model.length > 0) {
        models.add(model);
      }
    }
  }
  return [...models];
}
