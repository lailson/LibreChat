import { EModelEndpoint } from 'librechat-data-provider';
import { maxTokensMap } from './tokens';

// The map is typed as a literal per endpoint, so indexing it with a plain
// string is TS7053. These tests iterate model NAMES, which are strings by
// nature; the widening is the honest shape of what is being asked.
const janelas = maxTokensMap as unknown as Record<string, Record<string, number>>;

/**
 * Moved here from packages/data-schemas/src/methods/tx.spec.ts during the
 * 0.8.5 merge. The fork's pricing work added these models to tx.js AND gave
 * them a context window in this file; the test guarding the second half was
 * written beside the first, and git's rename detection carried it into
 * data-schemas — which cannot import @librechat/api. The models below are the
 * same list the pricing spec still checks, so a model added to one and not the
 * other fails one of the two.
 */
describe('context windows for the fork-priced models', () => {
  const geminiModels = ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.7-flash'];
  const sabiaModels = ['sabia-4', 'sabia-4-thinking', 'sabiazinho-4'];

  it('carries a context window for every new Gemini model', () => {
    geminiModels.forEach((model) => {
      expect(janelas[EModelEndpoint.google][model]).toBeDefined();
    });
  });

  it('carries a context window for every Sabiá model', () => {
    sabiaModels.forEach((model) => {
      expect(janelas[EModelEndpoint.custom][model]).toBeDefined();
    });
  });
});
