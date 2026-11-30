import { CalculatorToolDefinition } from '@librechat/agents';
import type { TEphemeralAgent, TModelSpec } from 'librechat-data-provider';

export const CALCULATOR_TOOL_NAME = CalculatorToolDefinition.name;

/**
 * Whether a chat without a persisted agent gets the `calculator` tool. The chat's
 * own toggle decides when it is set, so an explicit `false` is the user's opt-out
 * from a spec that turns it on; otherwise the spec's `calculator` default applies.
 */
export function wantsCalculator(
  ephemeralAgent?: Pick<TEphemeralAgent, 'calculator'> | null,
  modelSpec?: Pick<TModelSpec, 'calculator'> | null,
): boolean {
  return (ephemeralAgent?.calculator ?? modelSpec?.calculator) === true;
}
