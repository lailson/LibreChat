import { ReasoningEffort } from './schemas';
import { gpt6Tier } from './families';

type SamplingSupport = boolean | 'unknown' | 'without-reasoning';

export type ModelParameterCapabilities = {
  efforts: readonly ReasoningEffort[];
  temperature: SamplingSupport;
  topP: SamplingSupport;
};

const standard = [
  ReasoningEffort.none,
  ReasoningEffort.low,
  ReasoningEffort.medium,
  ReasoningEffort.high,
  ReasoningEffort.xhigh,
];
const extended = [...standard, ReasoningEffort.max];

/** Evidence as of 2026-11-25. Unknown sampling support preserves existing behavior. */
const capabilities: Readonly<Record<string, ModelParameterCapabilities>> = {
  // Canary runs 45677096145 / 45714341479: minimal/max return 400;
  // temperature returns 400 with medium effort (D11-1), not without reasoning.
  // top_p was not measured; do not infer its rejection from temperature.
  'gpt-5.4-mini': { efforts: standard, temperature: 'without-reasoning', topP: 'unknown' },
  // https://developers.openai.com/api/docs/models/gpt-5.4-nano
  'gpt-5.4-nano': { efforts: standard, temperature: 'unknown', topP: 'unknown' },
  // https://developers.openai.com/api/docs/guides/latest-model?model=gpt-5.4
  'gpt-5.4': { efforts: standard, temperature: 'without-reasoning', topP: 'without-reasoning' },
  // Canary runs above confirm efforts. Sampling: Azure reasoning documentation,
  // https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/reasoning (2026-11-20).
  'gpt-5.6-luna': { efforts: extended, temperature: false, topP: false },
  // https://developers.openai.com/api/docs/models/gpt-6.1-sol (no none/minimal)
  'gpt-6.1-sol': {
    efforts: extended.filter((effort) => effort !== ReasoningEffort.none),
    temperature: 'unknown',
    topP: 'unknown',
  },
  // https://developers.openai.com/api/docs/models/gpt-6-luna
  'gpt-6-luna': { efforts: extended, temperature: 'unknown', topP: 'unknown' },
  // https://developers.openai.com/api/docs/models/gpt-6.1-terra
  'gpt-6-terra': { efforts: extended, temperature: 'unknown', topP: 'unknown' },
};

/** Recognize documented models, their dated snapshots and GPT-6 point releases.
 * A new tier or provider-specific model is not evidence of these capabilities. */
export function getModelParameterCapabilities(
  model?: string | null,
): ModelParameterCapabilities | undefined {
  const name = model
    ?.toLowerCase()
    .replace(/^(?:openai|azure)\//, '')
    .replace(/@[^@/]+$/, '')
    .replace(/-\d{4}-\d{2}-\d{2}$/, '');
  const tier = gpt6Tier(name);
  const key = tier && tier !== 'sol' ? `gpt-6-${tier}` : name;
  return key != null && Object.prototype.hasOwnProperty.call(capabilities, key)
    ? capabilities[key]
    : undefined;
}

export function normalizeModelReasoningEffort(
  capabilities: ModelParameterCapabilities,
  effort: string,
): ReasoningEffort | undefined {
  if (effort === ReasoningEffort.unset) return ReasoningEffort.unset;
  const accepted = capabilities.efforts.find((value) => value === effort);
  if (accepted != null) return accepted;
  if (effort === ReasoningEffort.minimal || effort === ReasoningEffort.none) {
    return capabilities.efforts.find((value) => value === ReasoningEffort.low);
  }
  if (effort === ReasoningEffort.max) {
    return capabilities.efforts.find((value) => value === ReasoningEffort.xhigh);
  }
  return undefined;
}

export function modelAllowsSampling(support: SamplingSupport, effort?: string | null): boolean {
  if (support === 'without-reasoning') {
    return effort == null || effort === ReasoningEffort.unset || effort === ReasoningEffort.none;
  }
  return support !== false;
}
