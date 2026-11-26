import { getModelParameterCapabilities, normalizeModelReasoningEffort } from './capabilities';
import { ReasoningEffort } from './schemas';

describe('model capability identity and saved efforts', () => {
  it.each([
    ['gpt-5.4-mini', ReasoningEffort.minimal, ReasoningEffort.low],
    ['gpt-5.4-mini-2026-11-25', ReasoningEffort.max, ReasoningEffort.xhigh],
    ['gpt-5.6-luna', ReasoningEffort.max, ReasoningEffort.max],
    ['azure/gpt-6.1-sol@swedencentral', ReasoningEffort.none, ReasoningEffort.low],
    ['gpt-6-luna', ReasoningEffort.none, ReasoningEffort.none],
    ['gpt-6.1-terra', ReasoningEffort.unset, ReasoningEffort.unset],
  ])('resolves %s effort %s to %s', (model, effort, expected) => {
    const capabilities = getModelParameterCapabilities(model);
    expect(capabilities).toBeDefined();
    expect(normalizeModelReasoningEffort(capabilities!, effort)).toBe(expected);
  });

  it('discards an unrecognized saved effort rather than forwarding it', () => {
    expect(
      normalizeModelReasoningEffort(getModelParameterCapabilities('gpt-5.4-mini')!, 'invalid'),
    ).toBeUndefined();
  });

  it.each([
    undefined,
    'gpt-6-sol',
    'gpt-6.2-sol',
    'constructor',
    'gpt-5.6-future',
    'gpt-6-astra',
    'other/gpt-5.4-mini',
  ])('leaves undocumented model %s outside the table', (model) => {
    expect(getModelParameterCapabilities(model)).toBeUndefined();
  });
});
