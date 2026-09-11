/**
 * Cross-package sync validation (tokens.ts ↔ tx.ts).
 *
 * Upstream moved the original `api/models/tx.spec.js` sync block out of
 * data-schemas (it needs maxTokensMap, which lives in the api layer) but did
 * not land an equivalent here. This spec re-homes that guard: every model in
 * maxTokensMap must resolve to a price via getValueKey, no dated variant may
 * duplicate its base model's pricing/context, and every priced model needs a
 * context window. A fork that adds pricing models (gpt-5.6 / Claude 5 family)
 * without keeping tokens.ts and tx.ts in step fails here.
 */
import mongoose from 'mongoose';
import { EModelEndpoint } from 'librechat-data-provider';
import { createMethods, tokenValues } from '@librechat/data-schemas';
import { maxTokensMap } from '~/utils/tokens';
import { productionTxDeps } from '~/utils/tokens.deps.helper';

const { getValueKey } = createMethods(mongoose, productionTxDeps);

describe('tokens.ts and tx.ts sync validation', () => {
  it('should resolve all models in maxTokensMap to pricing via getValueKey', () => {
    const tokensKeys = Object.keys(maxTokensMap[EModelEndpoint.openAI]);
    const txKeys = Object.keys(tokenValues);

    const unresolved = [];

    tokensKeys.forEach((key) => {
      // Skip legacy token size mappings (e.g., '4k', '8k', '16k', '32k')
      if (/^\d+k$/.test(key)) return;

      // Skip generic pattern keys (end with '-' or ':')
      if (key.endsWith('-') || key.endsWith(':')) return;

      // Try to resolve via getValueKey
      const resolvedKey = getValueKey(key);

      // If it resolves and the resolved key has pricing, success
      if (resolvedKey && txKeys.includes(resolvedKey)) return;

      // If it resolves to a legacy key (4k, 8k, etc), also OK
      if (resolvedKey && /^\d+k$/.test(resolvedKey)) return;

      // If we get here, this model can't get pricing - flag it
      unresolved.push({
        key,
        resolvedKey: resolvedKey || 'undefined',
        context: maxTokensMap[EModelEndpoint.openAI][key],
      });
    });

    if (unresolved.length > 0) {
      console.log('\nModels that cannot resolve to pricing via getValueKey:');
      unresolved.forEach(({ key, resolvedKey, context }) => {
        console.log(`  - '${key}' → '${resolvedKey}' (context: ${context})`);
      });
    }

    expect(unresolved).toEqual([]);
  });

  it('should not have redundant dated variants with same pricing and context as base model', () => {
    const txKeys = Object.keys(tokenValues);
    const redundant = [];

    txKeys.forEach((key) => {
      // Check if this is a dated variant (ends with -YYYY-MM-DD)
      if (key.match(/.*-\d{4}-\d{2}-\d{2}$/)) {
        const baseKey = key.replace(/-\d{4}-\d{2}-\d{2}$/, '');

        if (txKeys.includes(baseKey)) {
          const variantPricing = tokenValues[key];
          const basePricing = tokenValues[baseKey];
          const variantContext = maxTokensMap[EModelEndpoint.openAI][key];
          const baseContext = maxTokensMap[EModelEndpoint.openAI][baseKey];

          const samePricing =
            variantPricing.prompt === basePricing.prompt &&
            variantPricing.completion === basePricing.completion;
          const sameContext = variantContext === baseContext;

          if (samePricing && sameContext) {
            redundant.push({
              key,
              baseKey,
              pricing: `${variantPricing.prompt}/${variantPricing.completion}`,
              context: variantContext,
            });
          }
        }
      }
    });

    if (redundant.length > 0) {
      console.log('\nRedundant dated variants found (same pricing and context as base):');
      redundant.forEach(({ key, baseKey, pricing, context }) => {
        console.log(`  - '${key}' → '${baseKey}' (pricing: ${pricing}, context: ${context})`);
        console.log(`    Can be removed - pattern matching will handle it`);
      });
    }

    expect(redundant).toEqual([]);
  });

  it('should have context windows in tokens.ts for all models with pricing in tx.ts (openAI catch-all)', () => {
    const txKeys = Object.keys(tokenValues);
    const missingContext = [];

    txKeys.forEach((key) => {
      // Skip legacy token size mappings (4k, 8k, 16k, 32k)
      if (/^\d+k$/.test(key)) return;

      // Check if this model has a context window defined
      const context = maxTokensMap[EModelEndpoint.openAI][key];

      if (!context) {
        const pricing = tokenValues[key];
        missingContext.push({
          key,
          pricing: `${pricing.prompt}/${pricing.completion}`,
        });
      }
    });

    if (missingContext.length > 0) {
      console.log('\nModels with pricing but missing context in tokens.ts:');
      missingContext.forEach(({ key, pricing }) => {
        console.log(`  - '${key}' (pricing: ${pricing})`);
        console.log(`    Add to tokens.ts openAIModels/bedrockModels/etc.`);
      });
    }

    expect(missingContext).toEqual([]);
  });
});
