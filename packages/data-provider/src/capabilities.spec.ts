import {
  getGoogleThinkingLevels,
  normalizeGoogleThinkingLevel,
  getModelParameterCapabilities,
  normalizeModelReasoningEffort,
} from './capabilities';
import { ReasoningEffort, ThinkingLevel } from './schemas';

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

describe('Google thinking levels #574', () => {
  it.each([
    ['gemini-4-carbon', ThinkingLevel.minimal, ThinkingLevel.low],
    ['gemini-4-hydrogen', ThinkingLevel.minimal, ThinkingLevel.low],
    ['gemini-4-neon', ThinkingLevel.high, ThinkingLevel.high],
    ['vertex/gemini-4-argon@eu', ThinkingLevel.minimal, ThinkingLevel.low],
    ['models/gemini-4-carbon-cyber-permissive', ThinkingLevel.minimal, ThinkingLevel.low],
    ['gemini-3.8-flash', ThinkingLevel.minimal, ThinkingLevel.low],
    ['gemini-4-carbon', ThinkingLevel.unset, ThinkingLevel.unset],
  ])('resolves %s level %s to %s', (model, level, expected) => {
    const levels = getGoogleThinkingLevels(model);
    expect(levels).toBeDefined();
    expect(levels).not.toContain(ThinkingLevel.minimal);
    expect(normalizeGoogleThinkingLevel(levels!, level)).toBe(expected);
  });

  it('accepts the upper-case wire form the server sends', () => {
    expect(normalizeGoogleThinkingLevel(getGoogleThinkingLevels('gemini-4-neon')!, 'MINIMAL')).toBe(
      ThinkingLevel.low,
    );
  });

  it.each([
    undefined,
    'gemini-3-flash-preview',
    'gemini-3.5-flash-lite',
    'gemini-40',
    'gemini-3.1-pro',
  ])('leaves %s outside the table', (model) => {
    expect(getGoogleThinkingLevels(model)).toBeUndefined();
  });
});
